// A chat's diagram in the built app: its page runs its own scripts, reaches no network, opens no
// window and leads nowhere, however it tries; a link asks first; and it is exported to files.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { expect, test } from "@playwright/test";

import { chatList, fakeClaude, freePort, launch, openChat, openFolder, repo, startTask } from "./helpers";

/** What an export needs of a page: a drawing, and a button that saves it as a picture. */
const DRAWN = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<div class="diagram-container"><svg viewBox="0 0 400 200" width="400" height="200"><rect width="400" height="200" fill="teal"/></svg></div>
<button data-format="png">PNG</button>
<script>
document.querySelector("button").onclick = () => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 8;
  canvas.toBlob((blob) => {
    const save = document.createElement("a");
    save.href = URL.createObjectURL(blob);
    save.download = "drawn.png";
    save.click();
  });
};
</script></body></html>`;

/** A page that tries every way out to `away`, and says in its title what its own origin can read. */
const hostile = (away: string) => `<!doctype html><html><head><meta charset="utf-8"><title>drawn</title>
<link rel="stylesheet" href="${away}/style.css"></head><body>
<h1>Drawn</h1><p id="tried"></p>
<a id="link" href="https://example.com/docs" target="_blank">docs</a>
<button id="self">leave</button>
<img src="${away}/picture.png"><iframe src="${away}/frame"></iframe>
<script>
(async () => {
  const tried = [];
  await fetch("${away}/fetch").then(() => tried.push("fetched"), () => {});
  try { new WebSocket("${away.replace("http", "ws")}/socket"); } catch {}
  try { navigator.sendBeacon("${away}/beacon"); } catch {}
  try { tried.push(parent.document.title); } catch {}
  try { localStorage.setItem("a", "b"); tried.push("stored"); } catch {}
  if (window.open("${away}/window")) tried.push("opened");
  try { top.location.href = "${away}/top"; } catch {}
  document.getElementById("tried").textContent = "tried: " + tried.join();
})();
document.getElementById("self").onclick = () => { location.href = "${away}/self"; };
addEventListener("pointerup", (event) => console.log("pressed " + event.target.id));
console.log("the page runs");
</script></body></html>`;

test("a diagram's page is shut in, asks before a link, and is exported", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-e2e-"));
  const home = join(dir, "home");
  const reached: string[] = [];
  const outside = createServer((request, response) => {
    reached.push(request.url ?? "");
    response.end("reached");
  });
  const port = await freePort();
  await new Promise<void>((done) => outside.listen(port, "127.0.0.1", () => done()));
  const app = await launch(home, await freePort(), {
    PATH: `${fakeClaude(dir)}${delimiter}${process.env.PATH ?? ""}`,
  });
  try {
    const page = await app.firstWindow();
    await openFolder(app, page, repo(dir));
    await chatList(page);
    await startTask(page, "draw the login");
    await openChat(page);
    const tab = page.getByRole("tab", { name: "Diagram" });
    await expect(tab).toBeHidden();

    // As agentd keeps one that the lead had drawn (core/diagram_views.py).
    const id = await page.evaluate(async () => {
      const state = (await window.openfleet.agentd.current()) as { projects: { agents: { id: string; role: string }[] }[] };
      return state.projects[0].agents.find((agent) => agent.role === "lead")!.id;
    });
    const folder = join(home, "run", "private", "agents", id, "diagrams");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "plan.html"), hostile(`http://127.0.0.1:${port}`));
    const description = { meta: { title: "The login" }, components: [{ id: "a", label: "Login form", change: "added" }] };
    writeFileSync(join(folder, "delta.html"), DRAWN);
    for (const name of ["delta", "plan"]) {
      writeFileSync(join(folder, `${name}.json`), JSON.stringify({ file: `${name}.json`, description }));
    }

    // The chat list reads again when the window comes to the front.
    await expect(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(tab).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    const frame = page.frameLocator("iframe.diagram-frame");
    let runs = 0;
    const pressed: string[] = [];
    page.on("console", (message) => {
      if (message.text() === "the page runs") runs += 1;
      if (message.text().startsWith("pressed ")) pressed.push(message.text().slice(8));
    });
    /** Clicks in the page until a click reaches it: on Linux a hidden window may not lead the first
     *  ones into a frame just shown. What the page does with the one that arrives is not retried. */
    const press = async (id: string) => {
      await expect(async () => {
        await frame.locator(`#${id}`).click({ timeout: 2_000 });
        await expect.poll(() => pressed.includes(id), { timeout: 1_000 }).toBe(true);
      }).toPass({ timeout: 20_000 });
    };
    await tab.click();
    await page.getByRole("button", { name: "Plan", exact: true }).click();
    await expect(page.getByRole("complementary", { name: "Planned" })).toContainText("Login form");
    await expect(frame.locator("#tried")).toHaveText("tried: ");
    await page.waitForTimeout(500); // what it tried last has had its time
    await expect(frame.getByRole("heading", { name: "Drawn" })).toBeVisible();
    expect(page.url()).toMatch(/^file:/);
    expect(reached).toEqual([]);
    expect(runs).toBe(1);

    // A link asks, and the browser gets its address only then.
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { opened?: string[] }).opened = opened;
      shell.openExternal = async (url) => void opened.push(url);
    });
    const opened = () => app.evaluate(() => (globalThis as { opened?: string[] }).opened);
    await press("link");
    const ask = page.getByRole("dialog", { name: "Open this link in your browser?" });
    await expect(ask).toContainText("https://example.com/docs");
    expect(await opened()).toEqual([]);
    await ask.getByRole("button", { name: "Open", exact: true }).click();
    await expect.poll(opened).toEqual(["https://example.com/docs"]);
    await page.getByRole("button", { name: "Open in browser" }).click();
    await expect.poll(async () => (await opened())?.at(-1)).toMatch(/^file:.*plan\.html$/);

    // Leading itself elsewhere gets it nowhere either.
    await press("self");
    await page.waitForTimeout(500);
    await expect(page.getByRole("complementary", { name: "Planned" })).toBeVisible();
    expect(reached).toEqual([]);

    await page.getByRole("button", { name: "What changed" }).click();
    for (const [item, name, starts] of [
      ["PNG picture", "out.png", "\x89PNG"],
      ["PDF", "out.pdf", "%PDF"],
    ]) {
      const target = join(dir, name);
      await app.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      }, target);
      await page.getByRole("button", { name: "Export" }).click();
      await page.getByRole("menuitem", { name: item }).click();
      const start = () => (existsSync(target) ? readFileSync(target).toString("latin1", 0, 4) : "");
      await expect.poll(start, { timeout: 30_000 }).toBe(starts);
      await expect(page.getByRole("alert")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Export" })).toBeEnabled();
    }
  } finally {
    await app.close();
    outside.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
