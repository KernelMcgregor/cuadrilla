// Agents drive the preview through the browser tools: an agent opens its preview, screenshots
// it and reads its console, and can't read a tab it didn't open and nobody shared with it.

import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { freePort, launch, openFolder, repo } from "./helpers";

const PAGE = `<!doctype html><title>my-app</title>
<h1>my-app</h1><button>Sign in</button>
<script>console.error("my-app failed to load the user")</script>`;

function serve(port: number): Promise<Server> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(PAGE);
  });
  return new Promise((done) => server.listen(port, "127.0.0.1", () => done(server)));
}

interface Content {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

test("an agent opens its preview, screenshots it, and can't read an unshared tab", async () => {
  const home = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const worktree = mkdtempSync(join(tmpdir(), "worktree-a-"));
  const web = await serve(await freePort());
  const address = web.address();
  const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const app = await launch(home, await freePort());
  try {
    const page = await app.firstWindow();
    await openFolder(app, page, repo(home));
    // What the service is given; the app keeps it out of its own environment.
    const [url, secret, inherited] = await app.evaluate(() => {
      const bridge = (globalThis as { openfleetBrowserBridge?: Record<string, string> })
        .openfleetBrowserBridge;
      return [
        bridge?.OPENFLEET_BROWSER_URL ?? "",
        bridge?.OPENFLEET_BROWSER_SECRET ?? "",
        process.env.OPENFLEET_BROWSER_SECRET ?? null,
      ];
    });
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(inherited).toBeNull();

    const agent = "fix-login-3f2a";
    const headers = (signature: string) => ({
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-openfleet-agent": agent,
      "x-openfleet-worktree": encodeURIComponent(worktree),
      authorization: `Bearer ${signature}`,
    });
    const signature = createHmac("sha256", secret).update(`${agent}\n${worktree}`).digest("hex");
    let next = 1;
    const call = async (name: string, args: Record<string, unknown>) => {
      const response = await fetch(url, {
        method: "POST",
        headers: headers(signature),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: next++,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        result: { content: Content[]; isError?: boolean };
      };
      return body.result;
    };

    // The agent opens its preview, in the background.
    const opened = await call("open_page", { url: `${origin}/` });
    expect(opened.isError).toBeUndefined();
    const id = /^Opened (p\d+):/.exec(opened.content[0].text ?? "")?.[1];
    expect(id).toBeDefined();

    // It reads it, screenshots it, and reads its console.
    const read = await call("read_page", { page: id });
    expect(read.content[0].text).toContain("Title: my-app");
    expect(read.content[0].text).toMatch(/- button "Sign in" \[ref=e\d+\]/);
    const shot = await call("screenshot_page", { page: id });
    // A failure shows the tool's error text.
    expect(shot.isError, shot.content[0].text).toBeUndefined();
    expect(shot.content[0]).toMatchObject({ type: "image", mimeType: "image/png" });
    const png = Buffer.from(shot.content[0].data ?? "", "base64");
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    // 1280 × 800, the size an agent's tab renders at off the window, at the screen's scale.
    const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    expect(width).toBeGreaterThanOrEqual(1280);
    expect(width * 800).toBe(height * 1280);
    const logged = await call("read_console", { page: id });
    expect(logged.content[0].text).toContain("[error] my-app failed to load the user");

    // A tab you opened, and didn't share, is out of its reach.
    const yours = await page.evaluate(
      ([worktree, url]) => window.openfleet.preview.open(worktree, url),
      [worktree, `${origin}/?yours`] as const,
    );
    const refused = await call("read_page", { page: yours });
    expect(refused).toEqual({
      content: [{ type: "text", text: `page ${yours} is not shared with you` }],
      isError: true,
    });
    const listed = await call("list_pages", {});
    expect(listed.content[0].text).not.toContain("?yours");

    // Once you share it, the agent can read it; once you stop, it can't.
    await page.evaluate(([id, agent]) => window.openfleet.preview.share(id, agent), [
      yours,
      agent,
    ] as const);
    const shared = await call("read_page", { page: yours });
    expect(shared.isError, shared.content[0].text).toBeUndefined();
    const sharedList = await call("list_pages", {});
    expect(sharedList.content[0].text).toContain(`${yours}  `);
    expect(sharedList.content[0].text).toContain("(shared with you by the user)");
    await page.evaluate(([id, agent]) => window.openfleet.preview.unshare(id, agent), [
      yours,
      agent,
    ] as const);
    expect((await call("read_page", { page: yours })).isError).toBe(true);

    // A caller signed with anything but the app's secret gets nothing.
    const forged = await fetch(url, {
      method: "POST",
      headers: headers("0".repeat(64)),
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list" }),
    });
    expect(forged.status).toBe(401);
  } finally {
    await app.close();
    web.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(worktree, { recursive: true, force: true });
  }
});
