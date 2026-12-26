// The preview's sessions: two worktrees' tabs on the same address don't share storage or
// cookies, and two tabs of one worktree do. Its drawer shows a page's console and requests.

import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";

import { fakeClaude, freePort, launch, openFolder, outsideRow, repo } from "./helpers";

function serve(port: number): Promise<Server> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><title>my-app</title><p>my-app</p>");
  });
  return new Promise((done) => server.listen(port, "127.0.0.1", () => done(server)));
}

/** Runs `script` in the preview page at `url`, once it has loaded. */
async function inPage(app: ElectronApplication, url: string, script: string): Promise<unknown> {
  await expect
    .poll(
      () =>
        app.evaluate(
          ({ webContents }, url) =>
            webContents.getAllWebContents().some((c) => c.getURL() === url && !c.isLoading()),
          url,
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
  return app.evaluate(
    ({ webContents }, [url, script]) =>
      webContents
        .getAllWebContents()
        .find((c) => c.getURL() === url)!
        .executeJavaScript(script),
    [url, script] as const,
  );
}

test("two worktrees' previews don't share storage; two tabs of one worktree do", async () => {
  const home = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const first = mkdtempSync(join(tmpdir(), "worktree-a-"));
  const second = mkdtempSync(join(tmpdir(), "worktree-b-"));
  const web = await serve(await freePort());
  const address = web.address();
  const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const app = await launch(home, await freePort());
  try {
    const page = await app.firstWindow();
    await openFolder(app, page, repo(home));
    const open = (worktree: string, url: string) =>
      page.evaluate(([worktree, url]) => window.openfleet.preview.open(worktree, url), [
        worktree,
        url,
      ] as const);

    // The same origin in each tab; the query only tells the tabs apart.
    await open(first, `${origin}/?tab=a1`);
    await inPage(
      app,
      `${origin}/?tab=a1`,
      "localStorage.setItem('who', 'a'); document.cookie = 'who=a; path=/'; true",
    );
    await open(second, `${origin}/?tab=b1`);
    await open(first, `${origin}/?tab=a2`);

    const read = "[localStorage.getItem('who'), document.cookie]";
    expect(await inPage(app, `${origin}/?tab=b1`, read)).toEqual([null, ""]);
    expect(await inPage(app, `${origin}/?tab=a2`, read)).toEqual(["a", "who=a"]);

    // One session per worktree, kept in the home.
    expect(readdirSync(join(home, "desktop", "previews"))).toHaveLength(2);
    const tabs = await page.evaluate(() => window.openfleet.preview.list());
    expect(tabs.map((tab) => [tab.worktree, tab.url])).toEqual([
      [first, `${origin}/?tab=a1`],
      [second, `${origin}/?tab=b1`],
      [first, `${origin}/?tab=a2`],
    ]);
  } finally {
    await app.close();
    web.close();
    for (const dir of [home, first, second]) rmSync(dir, { recursive: true, force: true });
  }
});

test("refuses an address that isn't http or https", async () => {
  const home = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const app = await launch(home, await freePort());
  try {
    const page = await app.firstWindow();
    await openFolder(app, page, repo(home));
    const refusal = await page.evaluate(() =>
      window.openfleet.preview.open("/tmp", "file:///etc/hosts").then(
        () => null,
        (error: Error) => error.message,
      ),
    );
    expect(refusal).toMatch(/only http and https/);
    expect(await page.evaluate(() => window.openfleet.preview.list())).toEqual([]);
  } finally {
    await app.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("a reload of the window's page takes the preview off the window", async () => {
  const home = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const worktree = mkdtempSync(join(tmpdir(), "worktree-"));
  const web = await serve(await freePort());
  const address = web.address();
  const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const app = await launch(home, await freePort());
  try {
    const page = await app.firstWindow();
    await openFolder(app, page, repo(home));
    await page.evaluate(([worktree, url]) => window.openfleet.preview.open(worktree, url), [
      worktree,
      `${origin}/`,
    ] as const);
    await page.evaluate(() =>
      window.openfleet.preview.place({ x: 352, y: 149, width: 640, height: 480 }, null),
    );
    // The views on the app's window, which loads the app's page; the offstage window loads none.
    const previews = () =>
      app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows().find((each) => each.webContents.getURL());
        return window?.contentView.children.length ?? -1;
      });
    await expect.poll(previews).toBe(1);
    await page.reload();
    await expect(page.getByTestId("shell")).toBeVisible({ timeout: 60_000 });
    await expect.poll(previews).toBe(0);
  } finally {
    await app.close();
    web.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(worktree, { recursive: true, force: true });
  }
});

test("the drawer shows a page's console.log and its fetch", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-e2e-")));
  const home = join(dir, "home");
  const bin = fakeClaude(dir);
  const path = repo(dir);
  const web = createServer((request, response) => {
    if (request.url === "/api/ping") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"ok":true}');
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(
      "<!doctype html><title>my-app</title><script>" +
        "console.log('hello from my-app'); fetch('/api/ping');" +
        "</script>",
    );
  });
  await new Promise<void>((done) => web.listen(0, "127.0.0.1", done));
  const address = web.address();
  const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const port = await freePort();
  const app = await launch(home, port, { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    await openFolder(app, page, path);
    // The Preview tab is a chat's: here an agent's outside any chat.
    const base = `http://127.0.0.1:${port}`;
    const spawned = await fetch(`${base}/api/agents`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ project: "my-app", task: "hello", name: "builder" }),
    });
    expect(spawned.status, await spawned.clone().text()).toBe(200);
    await outsideRow(page, "builder").getByRole("button").click({ timeout: 15_000 });
    const worktree = await page.evaluate(async () => {
      const state = (await window.openfleet.agentd.current()) as {
        projects: { agents: { name: string; cwd: string }[] }[];
      };
      return state.projects[0].agents.find((agent) => agent.name === "builder")!.cwd;
    });
    // No agent has a launch config here: the Preview tab shows once a page of the chat is open.
    await page.evaluate(([worktree, url]) => window.openfleet.preview.open(worktree, url), [
      worktree,
      `${origin}/`,
    ] as const);
    await page.getByRole("tab", { name: "Preview", exact: true }).click();

    await page.getByRole("button", { name: /^Console/ }).click();
    const console = page.getByRole("tabpanel", { name: "Console" });
    await expect(console.getByText("hello from my-app")).toBeVisible({ timeout: 30_000 });

    await page.getByRole("tab", { name: /^Network/ }).click();
    const ping = page.getByRole("tabpanel", { name: "Network" }).getByRole("row", {
      name: new RegExp(`GET ${origin}/api/ping 200`),
    });
    await expect(ping).toBeVisible({ timeout: 30_000 });
  } finally {
    await app.close();
    web.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
