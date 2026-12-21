// Electron's main process: the window, supervision of the Python service (ADR 0002), the
// renderer's way to it, the browser preview's tabs, and the browser tools agents drive them
// with (ADR 0005), and dictation (ADR 0009).

import { join, resolve } from "node:path";

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  safeStorage,
  session,
  shell,
  systemPreferences,
} from "electron";

import { AgentdClient } from "./agentd";
import {
  type AssignDeps,
  assignIssue,
  type AssignResult,
  type IssueDetailResult,
  readIssue,
} from "./assign";
import { bundleLayout, setupService } from "./bundle";
import { describeCliTool, installCliTool } from "./cliTool";
import { cliForge, PullReader, type PullsResult } from "./forge";
import { findProject, readGraph } from "./git";
import { isIssueKey } from "./issueRules";
import { IssueReader, type IssuesResult } from "./issues";
import { envLinear, type IssueSource, IssueSourceStore } from "./issueSource";
import { startBridge } from "./browserBridge";
import { DictationManager, EngineStore, hintsFrom, KeyStore, type Socket } from "./dictation";
import { findServer, LocalEngine, serverDeps } from "./whisper";
import { LayoutStore } from "./layouts";
import { type CheckLogResult, PullViewReader, type PullViewResult, taskBranch } from "./pullView";
import { fixSpawnHelper, terminalDeps } from "./pty";
import { previewDeps } from "./previewViews";
import { PreviewManager, type Rect, type Size } from "./previews";
import { recordedForge, recordedLinear } from "./recordedForge";
import { checksAtLaunch, describeRelease, isReleasePage, ReleaseChecker } from "./release";
import {
  type DraftDeps,
  PostedReviews,
  readDraft,
  type ReviewDraftResult,
  reviewTaskOf,
  submitDraft,
  type SubmitReviewResult,
} from "./reviewDraft";
import {
  ReviewRequestReader,
  type ReviewRequestsResult,
  startReview,
  type StartReviewResult,
} from "./reviews";
import { ServiceSupervisor } from "./service";
import { serviceSettings } from "./settings";
import {
  agentdDeps,
  cliToolDeps,
  homeDigest,
  releaseDeps,
  runGit,
  setupDeps,
  systemDeps,
} from "./system";
import { findAgent, TerminalManager } from "./terminals";

// The end-to-end tests run under xvfb, where the GPU process fails to start and Chromium falls
// back to software drawing partway through the launch; a hidden window made before that may
// never draw again, so a preview tab gives no screenshot (#226). Software drawing from the
// start has no fallback.
if (process.env.OPENFLEET_E2E === "1") app.disableHardwareAcceleration();

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    title: "openfleet",
    // The end-to-end tests drive the window without showing it on the desktop.
    show: process.env.OPENFLEET_E2E !== "1",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  if (process.env.ELECTRON_RENDERER_URL) window.loadURL(process.env.ELECTRON_RENDERER_URL);
  else window.loadFile(join(__dirname, "../renderer/index.html"));
  return window;
}

// A preview call's arguments come from the renderer: checked before they reach the manager.
const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function asRect(value: unknown): Rect {
  const rect = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const { x, y, width, height } = rect;
  if (!isNumber(x) || !isNumber(y) || !isNumber(width) || !isNumber(height)) {
    throw new Error("preview:place needs a rect");
  }
  if (width < 0 || height < 0) throw new Error("preview:place needs a rect");
  return { x, y, width, height };
}

function asSize(value: unknown): Size | null {
  if (value === null || value === undefined) return null;
  const size = (typeof value === "object" ? value : {}) as Record<string, unknown>;
  const { width, height } = size;
  if (!isNumber(width) || !isNumber(height) || width <= 0 || height <= 0) {
    throw new Error("preview:place needs a device size or null");
  }
  return { width, height };
}

/** How often the renderer hears which tabs' logs changed. */
const LOGGED_MS = 100;

function broadcast(channel: string, ...values: unknown[]): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, ...values);
}

const isText = (value: unknown): value is string => typeof value === "string";

async function main(): Promise<void> {
  // Before the window: a development run without a temporary home and port stops here.
  const { home, port } = serviceSettings(process.env, app.isPackaged);
  await app.whenReady();
  // The windows may use the microphone, for dictation, but not the camera or the screen; any
  // other request is granted, as Electron does with no handler. The preview's tabs have
  // sessions of their own, which grant nothing (previewViews.ts).
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    if (permission !== "media") return callback(true);
    const types = "mediaTypes" in details ? (details.mediaTypes ?? []) : [];
    callback(types.length > 0 && types.every((type) => type === "audio"));
  });

  // The preview's tabs (previews.ts), on the app's one window, and the browser tools agents
  // drive them with (browserBridge.ts), whose URL and secret the service gets.
  let mainWindow: BrowserWindow | null = null;
  // A busy page logs many times a second: the tabs whose logs changed go out together, at most
  // every LOGGED_MS.
  const loggedTabs = new Set<string>();
  let loggedTimer: ReturnType<typeof setTimeout> | null = null;
  const views = previewDeps(
    () => mainWindow,
    (tabs) => broadcast("preview:tabs", tabs),
    (id) => {
      loggedTabs.add(id);
      loggedTimer ??= setTimeout(() => {
        loggedTimer = null;
        broadcast("preview:logged", [...loggedTabs]);
        loggedTabs.clear();
      }, LOGGED_MS);
    },
  );
  const previews = new PreviewManager(views, home);
  const bridge = await startBridge(previews.agentHost());
  // The end-to-end tests sign as an agent would, so they need what the service gets.
  if (process.env.OPENFLEET_E2E === "1") {
    (globalThis as { openfleetBrowserBridge?: Record<string, string> }).openfleetBrowserBridge =
      bridge.env;
  }

  // The packaged app runs the service from the environment its bundled uv makes in the support
  // folder (bundle.ts); a development run, from the checkout with `uv run`.
  const support = app.getPath("userData");
  const bundle = app.isPackaged ? bundleLayout(process.resourcesPath, support) : null;
  const supervisor = new ServiceSupervisor(systemDeps, {
    port,
    home,
    homeDigest: homeDigest(home),
    // The development layout: the app in apps/desktop, the service in services/agentd.
    serviceDir: bundle ? support : resolve(app.getAppPath(), "../../services/agentd"),
    python: bundle ? [bundle.python] : undefined,
    prepare: bundle
      ? async () => {
          await setupService(setupDeps, bundle, app.getVersion(), process.env);
        }
      : null,
    // The secret goes to the service only, not into the app's own environment, which every
    // other child (a terminal, say) would inherit.
    env: { ...process.env, ...bridge.env },
  });

  ipcMain.handle("service:status", () => supervisor.current);
  const releases = new ReleaseChecker(releaseDeps, app.getVersion());
  const layouts = new LayoutStore(home);
  ipcMain.handle("layout:load", (_event, repo: unknown) =>
    typeof repo === "string" ? layouts.load(repo) : null,
  );
  ipcMain.handle("layout:save", (_event, repo: unknown, layout: unknown) => {
    if (typeof repo !== "string") throw new Error("layout:save needs a repo");
    return layouts.save(repo, layout);
  });
  // agentd's routes for the renderer, which can't reach it (see agentd.ts). A failure comes
  // back as a value: an error thrown here reaches the renderer wrapped in Electron's words.
  const agentd = new AgentdClient(agentdDeps, supervisor.url);
  ipcMain.handle("agentd:call", async (_event, method: unknown, path: unknown, body: unknown) => {
    try {
      if ((method !== "GET" && method !== "POST") || typeof path !== "string") {
        throw new Error("agentd:call needs a method and a path");
      }
      return { ok: true, data: await agentd.call(method, path, body) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  // One agent's new events for each window that shows its session: a window watches one agent
  // at a time, and its watch ends with it.
  const watches = new Map<number, { agentId: string; stop: () => void }>();
  const watched = new Set<number>(); // the windows whose end is already listened for
  const unwatch = (sender: number, agentId?: string) => {
    const watch = watches.get(sender);
    if (watch === undefined || (agentId !== undefined && watch.agentId !== agentId)) return;
    watch.stop();
    watches.delete(sender);
  };
  ipcMain.on("agentd:watch", (event, agentId: unknown, after: unknown) => {
    if (!isText(agentId) || typeof after !== "number") return;
    const sender = event.sender;
    unwatch(sender.id);
    try {
      const stop = agentd.agentEvents(agentId, after, (rows) => {
        if (!sender.isDestroyed()) sender.send("agentd:events", agentId, rows);
      });
      watches.set(sender.id, { agentId, stop });
    } catch {
      return; // not an agent id or an event id: nothing to watch
    }
    if (!watched.has(sender.id)) {
      watched.add(sender.id);
      sender.once("destroyed", () => {
        unwatch(sender.id);
        watched.delete(sender.id);
      });
    }
  });
  ipcMain.on("agentd:unwatch", (event, agentId: unknown) => {
    if (isText(agentId)) unwatch(event.sender.id, agentId);
  });
  // The live state is read while the service runs, and the last one kept for new windows.
  let liveState: unknown = null;
  let stopLive: (() => void) | null = null;
  ipcMain.handle("agentd:current", () => liveState);

  // Dictation: the engine chosen, the Deepgram key, encrypted with the OS keychain, whisper.cpp
  // for dictation on this machine (whisper.ts), and a stream for each window that dictates,
  // with hints from the live state (dictation.ts). The key never leaves here.
  const engines = new EngineStore(home);
  const keys = new KeyStore(home, safeStorage);
  // The model downloads through Electron's network stack, which follows the system's proxy.
  const local = new LocalEngine(
    home,
    serverDeps(fetch),
    () => findServer(process.env, process.platform),
    (url, init) => net.fetch(url, init),
  );
  const dictations = new DictationManager({
    engine: () => engines.read(),
    keys,
    local: () => local.transcriber(),
    open: (url, protocols) => new WebSocket(url, protocols) as unknown as Socket,
    hints: () => hintsFrom(liveState),
    microphone: () =>
      process.platform === "darwin"
        ? systemPreferences.askForMediaAccess("microphone")
        : Promise.resolve(true),
  });
  // A failure comes back as a value, as for agentd:call.
  const answer = async (run: () => Promise<unknown>) => {
    try {
      return { ok: true, data: (await run()) ?? null };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };
  ipcMain.handle("dictation:hasKey", () => keys.has());
  ipcMain.handle("dictation:saveKey", (_event, key: unknown) => answer(() => keys.save(key)));
  ipcMain.handle("dictation:forgetKey", () => answer(() => keys.clear()));
  ipcMain.handle("dictation:setup", () =>
    answer(async () => ({
      engine: await engines.read(),
      hasKey: await keys.has(),
      local: await local.status(),
    })),
  );
  ipcMain.handle("dictation:setEngine", (_event, engine: unknown) =>
    answer(() => engines.save(engine)),
  );
  ipcMain.handle("dictation:downloadModel", (event) => {
    const sender = event.sender;
    return answer(() =>
      local.models.download((received, total) => {
        if (!sender.isDestroyed()) sender.send("dictation:download", received, total);
      }),
    );
  });
  const dictating = new Set<number>(); // the windows whose end is already listened for
  ipcMain.handle("dictation:start", (event) => {
    const sender = event.sender;
    const tell = (channel: string, ...values: unknown[]) => {
      if (!sender.isDestroyed()) sender.send(channel, ...values);
    };
    if (!dictating.has(sender.id)) {
      dictating.add(sender.id);
      sender.once("destroyed", () => {
        dictations.cancel(sender.id);
        dictating.delete(sender.id);
      });
    }
    return answer(() =>
      dictations.start(sender.id, (id) => ({
        text: (text) => tell("dictation:text", id, text),
        ended: (error) => tell("dictation:ended", id, error),
      })),
    );
  });
  // Audio and the stop are sent without waiting for an answer, as keystrokes are.
  ipcMain.on("dictation:audio", (event, id: unknown, pcm: unknown) =>
    dictations.audio(event.sender.id, id, pcm),
  );
  ipcMain.on("dictation:stop", (event, id: unknown) => dictations.stop(event.sender.id, id));

  // The graph of a project's repo, found by name in the live state: never a path from the
  // renderer.
  ipcMain.handle("git:graph", async (_event, project: unknown) => {
    try {
      if (!isText(project)) throw new Error("git:graph needs a project");
      const found = findProject(liveState, project);
      if (found === null) throw new Error(`no project ${project}`);
      return { ok: true, data: await readGraph(runGit, found.path, found.base) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  // Its open pull requests, from the host of its origin remote; a failure is part of the answer.
  // The host: the user's sign-in, or recorded responses in an end-to-end run.
  const forge = recordedForge(process.env) ?? cliForge;
  const pulls = new PullReader({ run: runGit, forge, now: Date.now });
  ipcMain.handle("git:pulls", async (_event, project: unknown): Promise<PullsResult> => {
    const found = isText(project) ? findProject(liveState, project) : null;
    if (found === null) return { ok: false, error: `no project ${String(project)}` };
    return pulls.read(found.path);
  });
  // Its open issues, from the same host or the Linear team the project picked. The pick is kept
  // per repo by the main process, and read here rather than taken from the renderer.
  const linear = recordedLinear(process.env) ?? envLinear;
  const issueSources = new IssueSourceStore(home);
  const issues = new IssueReader({ run: runGit, forge, linear, now: Date.now });
  ipcMain.handle("git:issueSource", async (_event, project: unknown): Promise<IssueSource> => {
    const found = isText(project) ? findProject(liveState, project) : null;
    if (found === null) throw new Error(`no project ${String(project)}`);
    return issueSources.load(found.path);
  });
  ipcMain.handle("git:setIssueSource", async (_event, project: unknown, source: unknown) => {
    const found = isText(project) ? findProject(liveState, project) : null;
    if (found === null) throw new Error(`no project ${String(project)}`);
    await issueSources.save(found.path, source);
  });
  ipcMain.handle("git:issues", async (_event, project: unknown): Promise<IssuesResult> => {
    const found = isText(project) ? findProject(liveState, project) : null;
    if (found === null) return { ok: false, error: `no project ${String(project)}` };
    return issues.read(found.path, await issueSources.load(found.path));
  });
  // Assign to agent: one issue read now, then its task started as the repo's rules allow.
  const assignDeps: AssignDeps = {
    run: runGit,
    forge,
    linear,
    now: Date.now,
    async spawn(body) {
      const reply = (await agentd.call("POST", "/api/agents", body)) as { agent_id?: unknown };
      if (!isText(reply?.agent_id)) throw new Error("agentd gave no agent id");
      return { agent_id: reply.agent_id };
    },
    // The live state names the new task's branch soon after agentd starts it.
    async branchOf(agentId) {
      for (let tries = 0; tries < 20; tries += 1) {
        const task = taskBranch(liveState, agentId);
        if (task !== null) return task.branch;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      return null;
    },
  };
  const issueNumber = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value > 0;
  ipcMain.handle(
    "git:issue",
    async (_event, project: unknown, key: unknown): Promise<IssueDetailResult> => {
      const found = isText(project) ? findProject(liveState, project) : null;
      if (found === null) return { ok: false, error: `no project ${String(project)}` };
      if (!isIssueKey(key)) return { ok: false, error: "git:issue needs an issue key" };
      return readIssue(assignDeps, found.path, key, await issueSources.load(found.path));
    },
  );
  ipcMain.handle(
    "git:assignIssue",
    async (_event, project: unknown, key: unknown, fields: unknown): Promise<AssignResult> => {
      const found = isText(project) ? findProject(liveState, project) : null;
      if (found === null) return { ok: false, error: `no project ${String(project)}` };
      const { task, base, workflow } = (fields ?? {}) as Record<string, unknown>;
      const textOrNull = (value: unknown) =>
        isText(value) && value.trim() !== "" ? value.trim() : null;
      if (!isIssueKey(key) || !isText(task) || task.trim() === "") {
        return { ok: false, error: "git:assignIssue needs an issue key and a task" };
      }
      const source = await issueSources.load(found.path);
      return assignIssue(assignDeps, found.path, project as string, key, source, {
        task,
        base: textOrNull(base),
        workflow: textOrNull(workflow),
      });
    },
  );
  // The project's pull requests that wait for the user's review, and Review with agents: the
  // pull request's head fetched and the read-only review team started on it.
  const reviewRequests = new ReviewRequestReader({ run: runGit, forge, now: Date.now });
  ipcMain.handle(
    "git:reviewRequests",
    async (_event, project: unknown): Promise<ReviewRequestsResult> => {
      const found = isText(project) ? findProject(liveState, project) : null;
      if (found === null) return { ok: false, error: `no project ${String(project)}` };
      return reviewRequests.read(found.path);
    },
  );
  ipcMain.handle(
    "git:startReview",
    async (_event, project: unknown, number: unknown): Promise<StartReviewResult> => {
      const found = isText(project) ? findProject(liveState, project) : null;
      if (found === null) return { ok: false, error: `no project ${String(project)}` };
      if (!issueNumber(number)) return { ok: false, error: "git:startReview needs a number" };
      return startReview(assignDeps, found.path, project as string, number);
    },
  );
  // The draft review of a review task, and posting it once the user has confirmed it. The pull
  // request and the repo come from the task's `review-<N>` lead in the live state, never from
  // the renderer; only the edited review does, and it is checked before it is posted.
  const draftDeps: DraftDeps = {
    run: runGit,
    forge,
    now: Date.now,
    posted: new PostedReviews(),
    async answer(agentId) {
      // The detail has the whole answer, which the live state cuts short; no events wanted.
      const reply = (await agentd.call(
        "GET",
        `/api/agents/${agentId}/events?after=${Number.MAX_SAFE_INTEGER}`,
      )) as { agent?: Record<string, unknown> } | null;
      const agent = reply?.agent ?? {};
      const lastRun = agent.last_run as { result?: unknown } | null | undefined;
      const busy =
        agent.status === "running" ||
        Number(agent.children_running ?? 0) > 0 ||
        Number(agent.queued_runs ?? 0) > 0;
      return { busy, text: typeof lastRun?.result === "string" ? lastRun.result : null };
    },
  };
  const reviewRepo = (agentId: unknown) => {
    const review = isText(agentId) ? reviewTaskOf(liveState, agentId) : null;
    const found = review && findProject(liveState, review.project);
    return review && found ? { path: found.path, review } : null;
  };
  const NO_REVIEW = { ok: false, error: "This agent's task is not a review." } as const;
  ipcMain.handle("git:reviewDraft", async (_event, agentId: unknown): Promise<ReviewDraftResult> => {
    const repo = reviewRepo(agentId);
    return repo === null ? NO_REVIEW : readDraft(draftDeps, repo.path, repo.review);
  });
  ipcMain.handle(
    "git:submitReview",
    async (_event, agentId: unknown, submission: unknown): Promise<SubmitReviewResult> => {
      const repo = reviewRepo(agentId);
      if (repo === null) return NO_REVIEW;
      return submitDraft(draftDeps, repo.path, repo.review, submission);
    },
  );
  // The pull request of an agent's task: its project and branch come from the live state, so
  // the renderer names only the agent.
  const pullView = new PullViewReader({ run: runGit, forge, now: Date.now });
  const taskRepo = (agentId: unknown) => {
    const task = isText(agentId) ? taskBranch(liveState, agentId) : null;
    const found = task && findProject(liveState, task.project);
    return task && found ? { path: found.path, branch: task.branch } : null;
  };
  const NO_TASK = {
    ok: false,
    error: "This agent's task has no branch, so no pull request.",
  } as const;
  ipcMain.handle("git:pull", async (_event, agentId: unknown): Promise<PullViewResult> => {
    const repo = taskRepo(agentId);
    return repo === null ? NO_TASK : pullView.read(repo.path, repo.branch);
  });
  ipcMain.handle(
    "git:checkLog",
    async (_event, agentId: unknown, checkId: unknown): Promise<CheckLogResult> => {
      const repo = taskRepo(agentId);
      if (repo === null) return NO_TASK;
      if (!isText(checkId)) return { ok: false, error: "git:checkLog needs a check" };
      return pullView.checkLog(repo.path, checkId);
    },
  );

  // The terminals, in the agents' worktrees as the live state gives them: never a path from
  // the renderer.
  fixSpawnHelper();
  const terminals = new TerminalManager(terminalDeps, (id) => findAgent(liveState, id), agentd, {
    data: (id, chunk) => broadcast("terminal:data", id, chunk),
    changed: (list) => broadcast("terminal:changed", list),
  });
  // A new agent's worktree may not be there yet: it waits a little for it. The answer is a
  // value, as an error thrown in a handler reaches the renderer wrapped in Electron's words.
  ipcMain.handle("terminal:open", async (_event, agentId: unknown) => {
    try {
      if (!isText(agentId)) throw new Error("terminal:open needs an agent");
      return { ok: true, data: await terminals.open(agentId) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  // A take-over: agentd pauses the agent and gives the command, which runs here; the terminal
  // hands the agent back when that ends (or is ended by Hand back, closing it, or a quit).
  ipcMain.handle("terminal:takeover", async (_event, agentId: unknown) => {
    try {
      if (!isText(agentId)) throw new Error("terminal:takeover needs an agent");
      return { ok: true, data: await terminals.takeOver(agentId) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  // Started, not awaited: the tab shows how it ends (exited, or why the agent stays paused).
  ipcMain.handle("terminal:handback", (_event, id: unknown) => {
    if (isText(id)) void terminals.handBack(id);
  });
  ipcMain.handle("terminal:list", () => terminals.list());
  ipcMain.handle("terminal:attach", (_event, id: unknown) => (isText(id) ? terminals.attach(id) : ""));
  ipcMain.handle("terminal:seen", (_event, id: unknown) => isText(id) && terminals.seen(id));
  ipcMain.handle("terminal:close", (_event, id: unknown) => isText(id) && terminals.close(id));
  // Keystrokes and sizes are sent without waiting for an answer.
  ipcMain.on("terminal:write", (_event, id: unknown, data: unknown) => {
    if (isText(id) && isText(data)) terminals.write(id, data);
  });
  ipcMain.on("terminal:resize", (_event, id: unknown, cols: unknown, rows: unknown) => {
    if (isText(id) && Number.isInteger(cols) && Number.isInteger(rows)) {
      terminals.resize(id, cols as number, rows as number);
    }
  });

  // A failure comes back as a value, as for agentd:call: a URL the preview won't open, say.
  const preview = (channel: string, run: (...args: unknown[]) => unknown) =>
    ipcMain.handle(`preview:${channel}`, async (_event, ...args: unknown[]) => {
      try {
        return { ok: true, data: (await run(...args)) ?? null };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    });
  const tabId = (id: unknown): string => {
    if (!isText(id)) throw new Error("a preview call needs a tab id");
    return id;
  };
  preview("list", () => previews.list());
  preview("open", (worktree, url) => {
    if (!isText(worktree) || (url != null && !isText(url))) {
      throw new Error("preview:open needs a worktree, and a URL or nothing");
    }
    return previews.open(worktree, url ?? undefined);
  });
  preview("navigate", (id, url) => {
    if (!isText(url)) throw new Error("preview:navigate needs a URL");
    previews.navigate(tabId(id), url);
  });
  preview("back", (id) => previews.back(tabId(id)));
  preview("forward", (id) => previews.forward(tabId(id)));
  preview("reload", (id) => previews.reload(tabId(id)));
  preview("select", (id) => previews.select(tabId(id)));
  preview("close", (id) => previews.close(tabId(id)));
  preview("pick", (id) => previews.pick(tabId(id)));
  preview("cancelPick", () => previews.cancelPick());
  preview("log", (id) => previews.log(tabId(id)));
  preview("clearLog", (id) => previews.clearLog(tabId(id)));
  // Only from the window, which is yours: an agent never shares a tab with itself.
  const agentId = (agent: unknown): string => {
    if (!isText(agent) || agent === "") throw new Error("share a tab with an agent's id");
    return agent;
  };
  preview("share", (id, agent) => previews.share(tabId(id), agentId(agent)));
  preview("unshare", (id, agent) => previews.unshare(tabId(id), agentId(agent)));
  preview("place", (rect, device) => previews.place(asRect(rect), asSize(device)));
  preview("hide", () => previews.hide());

  const openWindow = () => {
    const opened = createWindow();
    mainWindow = opened;
    opened.on("closed", () => {
      // The tabs go with the window, and so does the hidden window they wait in, which would
      // otherwise keep the app from quitting.
      previews.closeAll();
      views.dispose();
      if (mainWindow === opened) mainWindow = null;
    });
  };

  supervisor.onStatus((status) => {
    broadcast("service:status", status);
    if (status.state === "running" && stopLive === null) {
      stopLive = agentd.live((state) => {
        liveState = state;
        broadcast("agentd:state", state);
      });
    } else if (status.state !== "running" && stopLive !== null) {
      stopLive();
      stopLive = null;
    }
  });
  supervisor.start();
  openWindow();

  // The check for a newer release (release.ts): at launch in the packaged app, and from the
  // app menu. The notice opens only a page of the project's Releases, in the user's browser.
  ipcMain.handle("release:status", () => releases.current);
  ipcMain.handle("release:open", async (_event, url: unknown) => {
    if (isReleasePage(url)) await shell.openExternal(url);
  });
  releases.onStatus((status) => broadcast("release:status", status));
  const checkFromMenu = async () => {
    const { message, url } = describeRelease(await releases.check());
    const options = {
      type: "info" as const,
      message,
      buttons: url ? ["Open the Release Page", "Close"] : ["OK"],
      defaultId: 0,
      cancelId: url ? 1 : 0,
    };
    const { response } = mainWindow
      ? await dialog.showMessageBox(mainWindow, options)
      : await dialog.showMessageBox(options);
    if (url && response === 0) await shell.openExternal(url);
  };
  // The packaged app's `openfleet` command on the PATH (cliTool.ts).
  const installCli = async (cli: string) => {
    const message = describeCliTool(await installCliTool(cliToolDeps, cli));
    const options = { type: "info" as const, message, buttons: ["OK"] };
    if (mainWindow) await dialog.showMessageBox(mainWindow, options);
    else await dialog.showMessageBox(options);
  };
  if (process.platform === "darwin") {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          role: "appMenu",
          submenu: [
            { role: "about" },
            { label: "Check for Updates…", click: () => void checkFromMenu() },
            ...(bundle
              ? [
                  {
                    label: "Install Command Line Tool…",
                    click: () => void installCli(bundle.cli),
                  },
                ]
              : []),
            { type: "separator" },
            { role: "services" },
            { type: "separator" },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            { role: "quit" },
          ],
        },
        { role: "fileMenu" },
        { role: "editMenu" },
        { role: "viewMenu" },
        { role: "windowMenu" },
      ]),
    );
  }
  if (checksAtLaunch(process.env, app.isPackaged)) void releases.check();

  app.on("activate", () => {
    if (mainWindow === null) openWindow();
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  // Stop a service this app started before quitting; one found running is left alone.
  let stopping = false;
  app.on("before-quit", (event) => {
    if (stopping) return;
    stopping = true;
    event.preventDefault();
    local.stop();
    // The take-overs are handed back while the service still runs.
    terminals
      .closeAll()
      .then(() => Promise.all([supervisor.stop(), bridge.close()]))
      .finally(() => app.quit());
  });
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
