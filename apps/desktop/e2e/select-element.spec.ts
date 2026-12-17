// Selecting an element in the preview (#56): Chromium's inspect mode through the tab's
// debugger, a click on the page, and the element it describes, mapped to its source by a
// `data-source` attribute. Then the whole way: the element goes to the composer of the agent
// whose worktree the tab shows, and is sent to it.

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";

import { fakeClaude, freePort, launch, repo } from "./helpers";

const PAGE =
  "<!doctype html><title>my-app</title>" +
  '<main data-source="src/App.tsx:3:5">' +
  '<h1>my-app</h1><button id="save" data-source="src/Save.tsx:4:7" ' +
  'style="position:absolute; left:40px; top:120px; width:120px; height:40px">Save</button>' +
  "</main>";

async function serve(): Promise<{ server: Server; origin: string }> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(PAGE);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { server, origin: `http://127.0.0.1:${port}/` };
}

/** Clicks the page at `url` at (x, y) of its viewport, as a mouse would. */
async function clickPage(app: ElectronApplication, url: string, x: number, y: number) {
  await app.evaluate(
    ({ webContents }, [url, x, y]) => {
      const page = webContents.getAllWebContents().find((each) => each.getURL() === url)!;
      page.sendInputEvent({ type: "mouseMove", x, y });
      page.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
      page.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
    },
    [url, x, y] as const,
  );
}

/** Waits until the page at `url` has loaded. */
async function loaded(app: ElectronApplication, url: string) {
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
}

test("picks the element clicked in the preview, mapped to its source", async () => {
  const home = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const worktree = mkdtempSync(join(tmpdir(), "worktree-a-"));
  const { server, origin } = await serve();
  const app = await launch(home, await freePort());
  try {
    const page = await app.firstWindow();
    const id = await page.evaluate(([worktree, url]) => window.openfleet.preview.open(worktree, url), [
      worktree,
      origin,
    ] as const);
    await page.getByRole("tab", { name: "Preview", exact: true }).click();
    await loaded(app, origin);

    const picking = () =>
      page.evaluate(() => window.openfleet.preview.list().then((tabs) => tabs[0].picking));

    // Escape in the page stops pointing, without an element.
    const stopped = page.evaluate((id) => window.openfleet.preview.pick(id), id);
    await expect.poll(picking).toBe(true);
    await expect(async () => {
      await app.evaluate(({ webContents }, url) => {
        const page = webContents.getAllWebContents().find((each) => each.getURL() === url)!;
        page.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
        page.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
      }, origin);
      expect(await picking()).toBe(false);
    }).toPass({ timeout: 20_000 });
    expect(await stopped).toBeNull();

    const picked = page.evaluate((id) => window.openfleet.preview.pick(id), id);
    await expect.poll(picking).toBe(true);
    // Clicked until the inspect mode, which turns on after `picking` shows, takes it.
    let element: Awaited<typeof picked> = null;
    await expect(async () => {
      await clickPage(app, origin, 100, 140);
      element = await Promise.race([picked, new Promise<null>((done) => setTimeout(done, 1_000, null))]);
      expect(element).not.toBeNull();
    }).toPass({ timeout: 20_000 });

    expect(element).toMatchObject({
      url: origin,
      tag: "button",
      selector: "button#save",
      text: "Save",
      source: "src/Save.tsx:4:7",
      box: { x: 40, y: 120, width: 120, height: 40 },
    });
    expect(element!.html).toContain('id="save"');
    expect(element!.styles).toMatchObject({ position: "absolute", width: "120px" });
    // The click went to the inspector, not to the page; and the page browses normally again.
    const tabs = await page.evaluate(() => window.openfleet.preview.list());
    expect(tabs[0].picking).toBe(false);
    // A screenshot of it, kept under the home.
    expect(element!.screenshot).toContain(join(home, "desktop", "selections"));
    expect(existsSync(element!.screenshot!)).toBe(true);
  } finally {
    await app.close();
    server.close();
    for (const dir of [home, worktree]) rmSync(dir, { recursive: true, force: true });
  }
});

test("sends the element selected to the agent whose worktree the tab shows", async () => {
  // A cold service start (up to a minute), a turn of the fake CLI to its end, and one more:
  // its waits add up to more than three minutes on a cold machine.
  test.setTimeout(300_000);
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const home = join(dir, "home");
  const bin = fakeClaude(dir);
  const path = repo(dir);
  const port = await freePort();
  const { server, origin } = await serve();
  const app = await launch(home, port, {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    FAKE_CLAUDE_LOG: join(dir, "fake-claude.jsonl"),
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("service-state")).toHaveAttribute("data-state", "running", {
      timeout: 60_000,
    });
    const base = `http://127.0.0.1:${port}`;
    const added = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ path, name: "my-app", provider: "claude" }),
    });
    expect(added.status, await added.clone().text()).toBe(200);

    const tasks = page.getByRole("region", { name: "Tasks" });
    await expect(tasks.getByRole("region", { name: "my-app" })).toBeVisible({ timeout: 15_000 });
    await tasks.getByRole("button", { name: "New task" }).click();
    const dialog = page.getByRole("dialog", { name: "New task" });
    await dialog.getByLabel("Task").fill("build the save button");
    await dialog.getByRole("button", { name: "Start task" }).click();
    await expect(dialog).toBeHidden();
    const lead = tasks.getByRole("listitem", { name: "lead" });
    await expect(lead.getByTestId("status")).toHaveAttribute("data-status", "done", {
      timeout: 60_000,
    });

    // You open the lead's app in its worktree, then select its Save button.
    const worktree = await page.evaluate(async () => {
      const state = (await window.openfleet.agentd.current()) as {
        projects: { agents: { name: string; cwd: string }[] }[];
      };
      return state.projects[0].agents.find((agent) => agent.name === "lead")!.cwd;
    });
    await page.evaluate(([worktree, url]) => window.openfleet.preview.open(worktree, url), [
      worktree,
      origin,
    ] as const);
    await page.getByRole("tab", { name: "Preview", exact: true }).click();
    await loaded(app, origin);
    const select = page.getByRole("button", { name: "Select an element" });
    await select.click();
    await expect(select).toHaveAttribute("aria-pressed", "true");

    const session = page.getByRole("tabpanel", { name: "Session" });
    const chip = session.getByRole("list", { name: "Attachments" }).getByText(
      "<button> src/Save.tsx:4:7",
    );
    await expect(async () => {
      await clickPage(app, origin, 100, 140);
      await expect(chip).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 20_000 });

    await session.getByRole("textbox", { name: "Message to lead" }).fill("make this bigger");
    await session.getByRole("button", { name: "Send now" }).click();
    const log = session.getByRole("list", { name: "Session of lead" });
    await expect(log.locator(".turn.you").last()).toContainText(/Source: `?src\/Save\.tsx:4:7/, {
      timeout: 30_000,
    });
  } finally {
    await app.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
