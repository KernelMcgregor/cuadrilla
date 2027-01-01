// What the end-to-end tests share: a free port, launching the built app against the real
// service in a temporary home, with nothing shown on the desktop, a fake Claude CLI and a repo.

import { execFileSync } from "node:child_process";
import { chmodSync, createWriteStream, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";

export function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.on("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => done(typeof address === "object" && address ? address.port : 0));
    });
  });
}

export async function launch(home: string, port: number, env: Record<string, string> = {}) {
  const app = await electron.launch({
    args: [resolve(__dirname, "..")],
    env: {
      ...process.env,
      ORCH_HOME: home,
      OPENFLEET_SERVICE_PORT: String(port),
      OPENFLEET_E2E: "1",
      ORCH_DESKTOP_NOTIFICATIONS: "off",
      ...env,
    },
  });
  keepOutput(app);
  await mendPerformance(app);
  await designSize(app);
  return app;
}

/** Gives the main process its `performance` back if Playwright cost it. Node loads that global when
 *  it is first read, and keeps what it then finds. Playwright's first call into the process reads it,
 *  and may interrupt the very load: it then stays undefined, every `fetch` of the process throws, and
 *  the app never hears the service it started (#807). Only an inspector can interrupt so, hence the
 *  repair is here and not in the app. */
function mendPerformance(app: ElectronApplication): Promise<void> {
  return app.evaluate(async () => {
    for (let tries = 0; globalThis.performance === undefined; tries += 1) {
      if (tries === 20) throw new Error("the main process has no performance global, and it can't be mended");
      console.error("e2e: the main process had lost its performance global; mending it (#807)");
      await new Promise((done) => setImmediate(done)); // the interrupted load ends first
      // Looked up each time: this call may be the one that interrupts, and gets the half-loaded module.
      const { performance } = process.getBuiltinModule("node:perf_hooks");
      Object.assign(globalThis, { performance });
    }
  });
}

/** Gives each of the app's windows the size the app is designed at, whatever screen the tests run
 *  on: on a smaller one the chats fold (renderer/layout/width.ts). */
function designSize(app: ElectronApplication): Promise<void> {
  return app.evaluate(({ app, BrowserWindow }) => {
    const fit = (window: Electron.BrowserWindow) => {
      // Not the one that holds the previews no window shows, which has no least size.
      if (!window.isDestroyed() && window.getMinimumSize()[0] > 0) window.setContentSize(1440, 900);
    };
    BrowserWindow.getAllWindows().forEach(fit);
    app.on("browser-window-created", (_event, window) => setImmediate(() => fit(window)));
  });
}

/** The logs named so far: a file is created only once its stream opens. */
const logs = new Set<string>();

/** Writes what the app and the service it starts print to the test's `app.log` (`app-2.log`
 *  for its second launch, and so on), which CI uploads with the rest of test-results/ when a
 *  test fails: Playwright keeps none of it. */
function keepOutput(app: ElectronApplication): void {
  let path = test.info().outputPath("app.log");
  for (let n = 2; logs.has(path) || existsSync(path); n += 1) {
    path = test.info().outputPath(`app-${n}.log`);
  }
  logs.add(path);
  const log = createWriteStream(path);
  log.on("error", () => {}); // a log that can't be written fails no test
  const child = app.process();
  child.stdout?.on("data", (chunk) => log.write(chunk));
  child.stderr?.on("data", (chunk) => log.write(chunk));
  // `close` comes once the pipes have drained, so the last lines are kept.
  child.once("close", () => log.end());
}

/** Answers the system's folder picker, which a test can't click, with `path`. Unless `guided`, a
 *  folder not opened before has had the first chat's guide, which would cover what a test clicks. */
export async function stubPicker(app: ElectronApplication, path: string, guided = false): Promise<void> {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, path);
  if (guided || !existsSync(path)) return;
  const page = await app.firstWindow();
  await page.waitForFunction(() => window.openfleet !== undefined);
  await page.evaluate(async (folder) => {
    const { layout } = window.openfleet;
    if ((await layout.load(folder)) === null) await layout.save(folder, { version: 2, guide: "done" });
  }, realpathSync(path));
}

/** Opens `path` from the welcome screen, once the service runs: the page then shows it. */
export async function openFolder(app: ElectronApplication, page: Page, path: string, guided = false) {
  await stubPicker(app, path, guided);
  await page.getByRole("button", { name: "Open folder…" }).click();
  await expect(page.getByTestId("shell")).toBeVisible({ timeout: 60_000 });
  await keepDesignSize(app, page);
}

/** Waits until the window has the size the app is designed at. On Linux a screen smaller than the
 *  window may still cut it down after it was created, and the chats then fold: a test that opens a
 *  folder without `openFolder` calls this once the folder shows. */
export async function keepDesignSize(app: ElectronApplication, page: Page): Promise<void> {
  const window = await app.browserWindow(page);
  await expect(async () => {
    await window.evaluate((each) => each.setContentSize(1440, 900));
    await expect.poll(() => page.evaluate(() => innerWidth), { timeout: 1_000 }).toBe(1440);
  }).toPass({ timeout: 15_000 });
}

const AGENTD = resolve(__dirname, "../../../services/agentd");
const ENGINE = join(AGENTD, "tests/fakecli/engine.py");
const PYTHON = join(AGENTD, ".venv/bin/python");

/** A `claude` that answers the availability check itself, plays an interactive session for a
 *  take-over (`claude --resume <session>` alone: it says so and ends on a line `exit`), and
 *  runs every other call (a turn, the model list) through the fake CLI's engine. */
export function fakeClaude(dir: string): string {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const script = [
    "#!/bin/sh",
    'if [ "$1" = "--version" ]; then echo "2.1.0 (Claude Code)"; exit 0; fi',
    'if [ "$1" = "--resume" ] && [ "$#" -eq 2 ]; then',
    '  echo "interactive session $2"',
    '  while read -r line; do [ "$line" = exit ] && exit 0; echo "you said: $line"; done',
    "  exit 0",
    "fi",
    `exec "${PYTHON}" "${ENGINE}" claude "$@"`,
    "",
  ].join("\n");
  writeFileSync(join(bin, "claude"), script);
  chmodSync(join(bin, "claude"), 0o755);
  return bin;
}

// The built-in default's team as a workflow without steps (services/agentd's
// workflows.as_team): a chat on Auto in a folder that names it runs as one team, with the plan
// gate, as it did before Auto had its lead pick a workflow, which the fake CLI never does.
const TEAM_WORKFLOW = `name: team
description: The built-in default as one team, without steps.
roles:
  lead: {model: opus, effort: high}
  worker: {model: sonnet, advisor: opus}
  hard-worker: {model: opus}
  explorer: {model: haiku}
  test-runner: {model: haiku}
  reviewer: {model: sonnet}
  curator: {model: sonnet}
team: {max_subagents: 6, hard_slice_worker: true, worktrees: shared}
messaging: {scope: siblings, cap_chars: 2000, blocking_budget: 5, digest: true}
gates: {questions: wait, plan: true, pr: true}
review: {reviewer: reviewer, target: diff}
finish: {commits: lead, curator: true, pr: true}
`;

/** Makes the team workflow the folder's default, in its .agents/config.yaml. */
export function teamWorkflow(path: string): void {
  mkdirSync(join(path, ".agents", "workflows"), { recursive: true });
  writeFileSync(join(path, ".agents", "workflows", "team.yaml"), TEAM_WORKFLOW);
  writeFileSync(join(path, ".agents", "config.yaml"), "workflow: team\n");
}

/** A repo with one commit on `main`, for the task's worktree to branch from, whose chats on
 *  Auto run as one team (teamWorkflow). */
export function repo(dir: string): string {
  const path = join(dir, "my-app");
  mkdirSync(path);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: path,
    });
  git("init", "-q", "-b", "main");
  teamWorkflow(path);
  git("add", ".agents");
  git("commit", "-q", "-m", "start");
  return path;
}

/** Shows the open chat's tabs, or those of none, from the New chat a folder opens on: ⌃` opens the
 *  Terminal's. */
export async function showTabs(page: Page): Promise<void> {
  await expect(page.getByRole("main", { name: "New chat" })).toBeVisible({ timeout: 60_000 });
  await page.keyboard.press("Control+Backquote");
  await expect(page.getByRole("tabpanel", { name: "Terminal" })).toBeVisible();
}

/** The sidebar's chats, once the service has the folder. */
export async function chatList(page: Page): Promise<Locator> {
  const chats = page.getByRole("region", { name: "Chats", exact: true });
  await expect(chats.getByRole("button", { name: "New chat" })).toBeEnabled({ timeout: 60_000 });
  return chats;
}

/** Opens the folder's only chat, wherever its state lists it. */
export async function openChat(page: Page): Promise<void> {
  await page
    .getByRole("region", { name: "Chats", exact: true })
    .getByRole("list", { name: /^(Working|Waiting on you|In review)$/ })
    .getByRole("listitem")
    .getByRole("button")
    .first()
    .click({ timeout: 30_000 });
}

/** The sidebar's row of an agent outside any chat. */
export const outsideRow = (page: Page, name: string): Locator =>
  page
    .getByRole("region", { name: "Chats", exact: true })
    .getByRole("list", { name: "Outside chats" })
    .getByRole("listitem")
    .filter({ hasText: name });

/** Starts a chat from New chat's composer, which opens it. */
export async function startChat(page: Page, message: string): Promise<void> {
  const chats = page.getByRole("region", { name: "Chats", exact: true });
  await chats.getByRole("button", { name: "New chat" }).click({ timeout: 15_000 });
  const composer = page.getByRole("form", { name: "New chat" });
  await composer.getByRole("textbox", { name: "Message" }).fill(message);
  await composer.getByRole("button", { name: "Send" }).click();
  await expect(composer).toBeHidden({ timeout: 15_000 });
}

/** Starts a task through agentd: a lead named `lead`, in a worktree of its own from the
 *  start. */
export async function startTask(page: Page, task: string): Promise<void> {
  await page.evaluate(async (task) => {
    const state = (await window.openfleet.agentd.current()) as { projects: { name: string }[] };
    await window.openfleet.agentd.call("POST", "/api/agents", {
      project: state.projects[0].name,
      task,
      role: "lead",
      worktree: true,
    });
  }, task);
}

/** The lead's reply that holds the text, whatever other agents, such as the reviewer, said since. */
export const leadSays = (log: Locator, text: string): Locator =>
  log.getByRole("listitem", { name: "Lead", exact: true }).filter({ hasText: text }).last();

/** Waits for a line of the conversation, which may be in a turn that is over, so folded: opens
 *  those until it shows. */
export async function inTurns(log: Locator, line: Locator, timeout = 60_000): Promise<void> {
  const folded = log.getByRole("button", { name: /^What .+ did$/, expanded: false });
  await expect(async () => {
    // The last ones first: opening one takes it out of those that are folded.
    for (let n = await folded.count(); n > 0 && !(await line.isVisible()); n--) {
      await folded.nth(n - 1).click({ timeout: 2_000 });
    }
    await expect(line).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout });
}
