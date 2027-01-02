// Electron's main process: the windows, one per folder (ADR 0013), supervision of the Python service (ADR 0002), the
// renderer's way to it, the browser preview's tabs, and the browser tools agents drive them
// with (ADR 0005), and dictation (ADR 0009, ADR 0034).

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
  net,
  type OpenDialogOptions,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
  type WebContents,
} from "electron";

import { AgentdClient, OWNER_SECRET_ENV } from "./agentd";
import { ABOUT_CREDITS, bundleLayout, forgeBinDir, setupService } from "./bundle";
import { serveChatWatches } from "./chatWatches";
import { exportDiagram } from "./diagramExport";
import {
  addressOf,
  asDiagramRef,
  DIAGRAM_SCHEME,
  type DiagramDeps,
  type DiagramRef,
  exportName,
  FORMATS,
  isDiagramAddress,
  servePage,
} from "./diagrams";
import { describeCliTool, installCliTool } from "./cliTool";
import { listFiles, readText } from "./files";
import { type BranchChecks, cliForge, PullReader, type PullsResult } from "./forge";
import { isSignInTarget, type SignInResult, SignIns } from "./forgeSignIn";
import {
  type Folder,
  FolderOpener,
  folderOfAgent,
  FolderWindows,
  folderState,
  type OpenOutcome,
  type OpenResult,
  RecentFolders,
  type ShownFolder,
  shownFolders,
} from "./folders";
import { type CommitDetails, readCommit, readCommitDiff } from "./commit";
import { type FileDiff, readFileDiff } from "./fileDiff";
import { findProject, type GitHead, readGraph, readHead } from "./git";
import type { Hunk } from "./hunks";
import { startBridge } from "./browserBridge";
import { cliGitLab, IssueActions } from "./issueActions";
import {
  DictationError,
  DictationManager,
  EngineStore,
  hintsFrom,
  KeyStore,
  type Socket,
  type Started,
  systemPane,
} from "./dictation";
import { helperPath, MacStream, runHelper } from "./speech";
import { findServer, LocalEngine, serverDeps } from "./whisper";
import { LayoutStore } from "./layouts";
import { isOutsideLink } from "./links";
import {
  checkCloneUrl,
  checkProjectName,
  cloneRepository,
  createProject,
  type NewFolderDeps,
} from "./newFolder";
import { checkoutPull, type PullChatResult } from "./pullChat";
import { FolderSync, type SyncStatus } from "./pullSync";
import { baseOf, findRepos, readRepos, repoPath, type RepoSummary } from "./repos";
import {
  type CheckLogResult,
  type PostResult,
  PullViewReader,
  type PullViewResult,
  taskBranch,
  taskWorktree,
} from "./pullView";
import { fixSpawnHelper, terminalDeps } from "./pty";
import { PreviewHub } from "./previewHub";
import { previewDeps } from "./previewViews";
import { localPage, type PreviewManager, type Rect, type Size } from "./previews";
import {
  recordedForge,
  recordedGitHub,
  recordedGitLab,
  recordedLinearTracker,
} from "./recordedForge";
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
  type ReviewDeps,
  ReviewRequestReader,
  type ReviewRequestsResult,
  startReview,
  type StartReviewResult,
} from "./reviews";
import { type ServiceStatus, ServiceSupervisor } from "./service";
import { serviceChecks } from "./serviceChecks";
import { type BranchList, Branches, chatBranches, chatSwitchRefusal, remoteBranches, worktreeOf } from "./branches";
import { type NewPullResult, openBranchPull } from "./branchPull";
import {
  SourceControl,
  type SourceState,
  SYNC_ACTIONS,
  type SyncAction,
  type SyncResult,
} from "./source";
import { type ConflictedFileResult, Conflicts, type ConflictState } from "./conflicts";
import { Stashes } from "./stashes";
import { chatTree, TaskReader, type TaskWork, unwatched } from "./tasks";
import { serviceSettings } from "./settings";
import { useLoginShellPath } from "./shellPath";
import {
  agentdDeps,
  cliToolDeps,
  folderSystem,
  homeDigest,
  newFolderSystem,
  releaseDeps,
  runGit,
  runGitRemote,
  setupDeps,
  systemDeps,
} from "./system";
import { ReadyPreviews, servesPage } from "./readyPreviews";
import { agentGone, findAgent, type TerminalInfo, TerminalManager } from "./terminals";
import { chatOf, cliGitHub, keyedLinear, Trackers } from "./trackers";
import { serveLinearKey, serveTrackers } from "./trackersIpc";

// The end-to-end tests run under xvfb, where the GPU process fails to start and Chromium falls
// back to software drawing partway through the launch; a hidden window made before that may
// never draw again, so a preview tab gives no screenshot (#226). Software drawing from the
// start has no fallback.
if (process.env.OPENFLEET_E2E === "1") app.disableHardwareAcceleration();

// Said before the app is ready, as Electron asks: the diagrams' pages have addresses of their own.
protocol.registerSchemesAsPrivileged([
  { scheme: DIAGRAM_SCHEME, privileges: { standard: true, secure: true } },
]);

function createWindow(): BrowserWindow {
  // As wide as the app is designed at, where the screen has it; under 800 its top bar has no room.
  const room = screen.getPrimaryDisplay().workAreaSize;
  const window = new BrowserWindow({
    width: Math.min(1440, room.width),
    height: Math.min(900, room.height),
    minWidth: 800,
    minHeight: 480,
    title: "cuadrilla",
    // On macOS the close, minimise and full-screen buttons sit in the app's own top bar, next to
    // the folder's name, with no title bar of their own (styles.css: .topbar).
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 14, y: 14 } }
      : {}),
    // The end-to-end tests drive the window without showing it on the desktop.
    show: process.env.OPENFLEET_E2E !== "1",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // A link in a text (renderer/design/Markdown.tsx) opens in the user's browser, and nothing
  // leads the window itself away from the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isOutsideLink(url)) void shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event) => {
    if (event.url !== window.webContents.getURL()) event.preventDefault();
  });
  // The only frames are the diagrams' (diagrams.ts), and nothing leads one of them elsewhere.
  window.webContents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !isDiagramAddress(event.url)) event.preventDefault();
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

/** How often to see whether a folder's pull requests are due a look (pullSync.ts says when). */
const SYNC_TICK_MS = 5000;

/** How often the renderer hears which tabs' logs changed. */
const LOGGED_MS = 100;

function broadcast(channel: string, ...values: unknown[]): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, ...values);
}

function tell(window: BrowserWindow | null, channel: string, ...values: unknown[]): void {
  if (window && !window.isDestroyed()) window.webContents.send(channel, ...values);
}

/** Shows a window that is already open. An end-to-end run's windows stay hidden. */
function bringForward(window: BrowserWindow): void {
  if (process.env.OPENFLEET_E2E === "1") return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

const isText = (value: unknown): value is string => typeof value === "string";

async function main(): Promise<void> {
  // Before the window: a development run without a temporary home and port stops here.
  const { home, port } = serviceSettings(process.env, app.isPackaged);
  // Started from the Dock or Finder, the app has launchd's short PATH: take the login shell's
  // before anything starts a program (shellPath.ts), with the bundled gh and glab last.
  const pathReady = app.isPackaged
    ? useLoginShellPath([forgeBinDir(process.resourcesPath)])
    : Promise.resolve();
  await app.whenReady();
  await pathReady;
  if (app.isPackaged) app.setAboutPanelOptions({ credits: ABOUT_CREDITS });
  // The windows may use the microphone, for dictation, but not the camera or the screen; any
  // other request is granted, as Electron does with no handler. The preview's tabs have
  // sessions of their own, which grant nothing (previewViews.ts).
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    if (permission !== "media") return callback(true);
    const types = "mediaTypes" in details ? (details.mediaTypes ?? []) : [];
    callback(types.length > 0 && types.every((type) => type === "audio"));
  });

  // The windows, each with its folder (folders.ts), and the last live state.
  const windows = new FolderWindows<BrowserWindow>();
  const folderOf = (sender: WebContents): Folder | null => {
    const window = BrowserWindow.fromWebContents(sender);
    return window && windows.folderOf(window);
  };
  let liveState: unknown = null;

  // The preview's tabs (previews.ts), each folder's on its own window (previewHub.ts), and the
  // browser tools agents drive them with (browserBridge.ts), whose URL and secret the service
  // gets.
  const previews = new PreviewHub(home, (folder) => {
    // A busy page logs many times a second: the tabs whose logs changed go out together, at
    // most every LOGGED_MS.
    const loggedTabs = new Set<string>();
    let loggedTimer: ReturnType<typeof setTimeout> | null = null;
    return previewDeps(
      () => windows.windowOf(folder),
      (tabs) => tell(windows.windowOf(folder), "preview:tabs", tabs),
      (id) => {
        loggedTabs.add(id);
        loggedTimer ??= setTimeout(() => {
          loggedTimer = null;
          tell(windows.windowOf(folder), "preview:logged", [...loggedTabs]);
          loggedTabs.clear();
        }, LOGGED_MS);
      },
    );
  });
  // Each folder's issue trackers (trackers.ts), read while its window is open. Leads set statuses
  // in them through the browser tools' server. The Linear key is encrypted with the OS keychain,
  // as the Deepgram key is, and never goes back to the renderer.
  const linearKey = new KeyStore(home, safeStorage, { service: "Linear", file: "linear-key.bin" });
  const trackers = new Trackers(home, {
    run: runGit,
    github: recordedGitHub(process.env) ?? cliGitHub,
    linear:
      recordedLinearTracker(process.env) ??
      ((team) => keyedLinear(team, () => linearKey.read(), { env: process.env })),
    now: Date.now,
    later(ms, work) {
      const timer = setTimeout(work, ms);
      return () => clearTimeout(timer);
    },
    changed: (path) => tell(windows.windowOf(path), "issues:changed"),
  });
  serveTrackers(ipcMain, trackers, (sender) => folderOf(sender)?.path ?? null);
  serveLinearKey(ipcMain, linearKey, () => trackers.linearKeyChanged());
  // Signing in to GitHub or GitLab with the CLI's device code, shown in the window that asked
  // (forgeSignIn.ts). The browser opens only the page the CLI named, on the host signed in to.
  const signIns = new SignIns();
  ipcMain.handle("forge:signIn", async (event, target: unknown): Promise<SignInResult> => {
    if (!isSignInTarget(target)) return { ok: false, error: "Not a host to sign in to." };
    const result = await signIns.signIn(target, (code) => {
      if (!event.sender.isDestroyed()) event.sender.send("forge:signInCode", code);
    });
    if (result.ok && target.forge === "github") void trackers.githubSignedIn().catch(() => {});
    return result;
  });
  ipcMain.handle("forge:signInOpen", async () => {
    const page = signIns.page();
    if (page !== null) await shell.openExternal(page);
  });
  ipcMain.handle("forge:signInCancel", () => signIns.cancel());
  // The diagrams' pages (diagrams.ts), which the service names the file of, their exports and the
  // way to open one in the browser.
  const diagramDeps: DiagramDeps = {
    page: (ref) => agentd.diagramPage(ref),
    read: (path) => readFile(path, "utf8"),
  };
  protocol.handle(DIAGRAM_SCHEME, ({ url }) => servePage(url, diagramDeps, true));
  const diagram = (channel: string, run: (sender: WebContents, ref: DiagramRef, ...args: unknown[]) => Promise<unknown>) =>
    ipcMain.handle(`diagram:${channel}`, async (event, ref: unknown, ...args: unknown[]) => {
      try {
        return { ok: true, data: (await run(event.sender, asDiagramRef(ref), ...args)) ?? null };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    });
  diagram("prepare", async (_sender, ref) => void (await agentd.diagramPage(ref)));
  diagram("open", async (_sender, ref) =>
    shell.openExternal(pathToFileURL(await agentd.diagramPage(ref)).href),
  );
  diagram("export", async (sender, ref, format, title, dark) => {
    const as = FORMATS.find((each) => each === format);
    if (as === undefined || !isText(title)) throw new Error("Not a format to export to.");
    await agentd.diagramPage(ref); // says why there is none before it asks where to save it
    const from = BrowserWindow.fromWebContents(sender);
    const options = { defaultPath: exportName(title, as), filters: [{ name: as.toUpperCase(), extensions: [as] }] };
    const { canceled, filePath } = from
      ? await dialog.showSaveDialog(from, options)
      : await dialog.showSaveDialog(options);
    if (canceled || !filePath) return false;
    // A sheet of paper is white.
    const theme = as === "png" && dark === true ? "dark" : "light";
    await exportDiagram(`${addressOf(ref)}?theme=${theme}`, as, filePath, diagramDeps);
    return true;
  });
  // The owner's secret: the service takes answers to approvals only with it (agentd.ts), and signs
  // with it what you confirmed on an issue's card.
  const ownerSecret = randomBytes(32).toString("hex");
  const issueActions = new IssueActions({
    run: runGit,
    places: (path) => trackers.places(path),
    issueOf: (path, chat) => trackers.issueOf(path, chat),
    gitlab: recordedGitLab(process.env) ?? cliGitLab,
    asks: (agent, action, source) => agentd.issueAsks(agent, action, source),
  });
  // A new agent may open a tab before the live state names it: it goes to the folder used last.
  const bridge = await startBridge(
    previews.agentHost(({ agent }) => {
      const folder = folderOfAgent(liveState, agent) ?? windows.lastFolder()?.path;
      if (folder === undefined) throw new Error("no folder is open in cuadrilla for this page");
      return folder;
    }),
    async (agent, issue, status) => {
      const folder = folderOfAgent(liveState, agent);
      if (folder === null) throw new Error("cuadrilla doesn't know this agent's project yet");
      return trackers.setByAgent(folder, chatOf(liveState, agent), issue, status);
    },
    async (agent, asked, confirmed) => {
      const folder = folderOfAgent(liveState, agent);
      if (folder === null) throw new Error("cuadrilla doesn't know this agent's project yet");
      return issueActions.run(folder, chatOf(liveState, agent), asked, confirmed);
    },
    ownerSecret,
  );
  // The end-to-end tests sign as an agent would, and set up a folder as the owner would, so they
  // need what the service gets.
  if (process.env.OPENFLEET_E2E === "1") {
    (globalThis as { openfleetBrowserBridge?: Record<string, string> }).openfleetBrowserBridge =
      bridge.env;
    (globalThis as { openfleetOwnerSecret?: string }).openfleetOwnerSecret = ownerSecret;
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
    env: { ...process.env, ...bridge.env, [OWNER_SECRET_ENV]: ownerSecret },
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
  // How the app looks is one setting for every folder. The other windows follow a change at once;
  // the one that made it already shows it, and may be past it (a slider being dragged).
  const appearance = new LayoutStore(home, "appearance");
  ipcMain.handle("appearance:load", () => appearance.load("user"));
  ipcMain.handle("appearance:save", (event, value: unknown) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.webContents !== event.sender) window.webContents.send("appearance:changed", value);
    }
    return appearance.save("user", value);
  });
  // agentd's routes for the renderer, which can't reach it (see agentd.ts). A failure comes
  // back as a value: an error thrown here reaches the renderer wrapped in Electron's words.
  const agentd = new AgentdClient(agentdDeps, supervisor.url, ownerSecret);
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
  serveChatWatches(ipcMain, (chatId, onPush) => agentd.chat(chatId, onPush));
  // The live state is read while the service runs, and the last one kept for new windows. A
  // window gets its folder's part of it.
  let stopLive: (() => void) | null = null;
  ipcMain.handle("agentd:current", (event) =>
    folderState(liveState, folderOf(event.sender)?.path ?? null),
  );

  // Dictation: the engine chosen, the Mac's own speech recognition (speech.ts), the Deepgram key,
  // encrypted with the OS keychain, whisper.cpp (whisper.ts), and a stream for each window that dictates,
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
  const speech = helperPath(process.platform, {
    packaged: app.isPackaged,
    resources: process.resourcesPath,
    app: app.getAppPath(),
  });
  const dictations = new DictationManager({
    engine: () => engines.read(),
    keys,
    local: () => local.transcriber(),
    mac:
      speech === null
        ? null
        : (hints, listener) => {
              if (!existsSync(speech)) {
                throw new DictationError("Build the speech helper first: node scripts/build-speech.mjs");
              }
              return new MacStream(runHelper(speech, hints), listener);
            },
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
  ipcMain.handle("dictation:saveKey", (_event, key: unknown) => answer(() => keys.save(key)));
  ipcMain.handle("dictation:forgetKey", () => answer(() => keys.clear()));
  ipcMain.handle("dictation:setup", () =>
    answer(async () => ({
      engine: await engines.read(),
      mac: speech !== null,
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
    return answer(async (): Promise<Started> => {
      try {
        const id = await dictations.start(sender.id, (id) => ({
          text: (text) => tell("dictation:text", id, text),
          ended: (error) => tell("dictation:ended", id, error),
        }));
        return { id };
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error),
          fix: error instanceof DictationError ? error.fix : "settings",
        };
      }
    });
  });
  ipcMain.on("dictation:cancel", (event) => dictations.cancel(event.sender.id));
  ipcMain.handle("dictation:openSystem", (_event, fix: unknown) =>
    answer(async () => {
      const pane = process.platform === "darwin" ? systemPane(fix) : null;
      if (pane !== null) await shell.openExternal(pane);
    }),
  );
  // Audio and the stop are sent without waiting for an answer, as keystrokes are.
  ipcMain.on("dictation:audio", (event, id: unknown, pcm: unknown) =>
    dictations.audio(event.sender.id, id, pcm),
  );
  ipcMain.on("dictation:stop", (event, id: unknown) => dictations.stop(event.sender.id, id));

  // A project's repo, found by names, the project's in the live state and the repo's among those
  // of its folder (repos.ts): never by a path from the renderer.
  const projectRepo = async (
    project: unknown,
    repo: unknown,
  ): Promise<{ path: string; base: string } | null> => {
    const found = isText(project) ? findProject(liveState, project) : null;
    const path = found && (await repoPath(found.path, repo));
    if (!found || !path) return null;
    return path === found.path ? found : { path, base: await baseOf(runGit, path) };
  };
  /** The name the page gave; one that is no text names no repository. */
  const named = (repo: unknown) =>
    repo === undefined || repo === null ? undefined : isText(repo) ? repo : "";
  const noRepo = (project: unknown, repo: unknown) =>
    isText(repo) ? `no repository ${repo} in ${String(project)}` : `no project ${String(project)}`;
  ipcMain.handle("git:graph", async (_event, project: unknown, repo: unknown) => {
    try {
      if (!isText(project)) throw new Error("git:graph needs a project");
      const found = await projectRepo(project, repo);
      if (found === null) throw new Error(noRepo(project, repo));
      return { ok: true, data: await readGraph(runGit, found.path, found.base) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  /** The repo of that name in the window's folder; its only one, or the folder, without a name. */
  const windowRepo = async (sender: WebContents, repo: unknown): Promise<string | null> => {
    const folder = folderOf(sender);
    return folder && repoPath(folder.path, repo);
  };
  // The repos of the window's folder, each with its branch and what it has to push and commit.
  ipcMain.handle("git:repos", (event): Promise<RepoSummary[]> | [] => {
    const folder = folderOf(event.sender);
    return folder === null ? [] : readRepos(runGit, folder.path);
  });
  // The branch checked out in the window's folder, for its top bar.
  ipcMain.handle("git:head", async (event): Promise<GitHead | null> => {
    const path = await windowRepo(event.sender, null);
    if (path === null) return null;
    const head = await readHead(runGit, path);
    if (head !== null) return head;
    // A folder of several repositories has no branch, but its chats' pull requests need a remote.
    const repos = await findRepos(path);
    const heads = await Promise.all(repos.map((repo) => readHead(runGit, repo.path)));
    return heads.some((each) => each?.remote) ? { branch: null, toPush: null, remote: true } : null;
  });
  // Its Source control view: what it has to commit, push and pull, and the view's actions.
  const source = new SourceControl(runGit, runGitRemote, (path) => shell.trashItem(path));
  // In a chat's worktree, whose settings its agents can write, only what you ask for runs.
  const chatSource = new SourceControl(unwatched(runGit), unwatched(runGitRemote), (path) =>
    shell.trashItem(path),
  );
  const conflicts = new Conflicts(source, runGit, runGitRemote);
  const chatConflicts = new Conflicts(chatSource, unwatched(runGit), unwatched(runGitRemote));
  /** Where the page's action is: a repository of the window's folder or, with a chat's id, that
   *  chat's worktree of it; null when there is none: never the checkout in its place. */
  const placeOf = async (sender: WebContents, repo: unknown, chat: unknown) => {
    if (chat === undefined) {
      const path = await windowRepo(sender, repo);
      return path === null ? null : { path, run: runGit, source, conflicts };
    }
    const folder = folderOf(sender);
    const path = folder && (await chatTree(runGit, liveState, folder.path, chat, repo));
    return path
      ? { path, run: unwatched(runGit), source: chatSource, conflicts: chatConflicts }
      : null;
  };
  const noPlace = (chat: unknown) =>
    chat === undefined
      ? "This window has no such repository."
      : "This chat has no worktree there now.";
  ipcMain.handle("git:source", async (event, repo: unknown): Promise<SourceState | null> => {
    const path = await windowRepo(event.sender, repo);
    return path === null ? null : source.read(path);
  });
  // What each chat has in its worktree, for the sections by task.
  const taskReaders = new Map<string, TaskReader>();
  ipcMain.handle("git:tasks", async (event): Promise<TaskWork[]> => {
    const folder = folderOf(event.sender);
    if (folder === null) return [];
    const reader = taskReaders.get(folder.path) ?? new TaskReader(runGit);
    taskReaders.set(folder.path, reader);
    return reader.read(liveState, folder.path);
  });
  ipcMain.handle("git:sync", async (event, action: unknown, repo: unknown): Promise<SyncResult> => {
    const path = await windowRepo(event.sender, repo);
    if (path === null) return { ok: false, error: "This window has no such repository." };
    if (!SYNC_ACTIONS.includes(action as SyncAction))
      return { ok: false, error: "git:sync needs fetch, pull or push" };
    return source.sync(path, action as SyncAction);
  });
  /** The branch the page showed; null for a detached head. */
  const isSeen = (value: unknown): value is string | null => value === null || isText(value);
  // Commit, then push: to the branch's remote, or to another branch there. Your checkout alone: a
  // chat's work leaves its worktree by Land.
  ipcMain.handle(
    "git:commitPush",
    async (event, message: unknown, to: unknown, repo: unknown, seen: unknown): Promise<SyncResult> => {
      const path = await windowRepo(event.sender, repo);
      if (path === null) return { ok: false, error: "This window has no such repository." };
      if (typeof message !== "string" || !(to === undefined || typeof to === "string"))
        return { ok: false, error: "git:commitPush needs a message" };
      return source.commitPush(path, message, to, isSeen(seen) ? seen : undefined);
    },
  );
  ipcMain.handle("git:remoteBranches", async (event, repo: unknown): Promise<string[]> => {
    const path = await windowRepo(event.sender, repo);
    return path === null ? [] : remoteBranches(runGit, path);
  });
  ipcMain.handle("git:addRemote", async (event, url: unknown, repo: unknown): Promise<SyncResult> => {
    const path = await windowRepo(event.sender, repo);
    if (path === null) return { ok: false, error: "This window has no such repository." };
    if (!isText(url)) return { ok: false, error: "Give the remote's URL." };
    return source.addRemote(path, url);
  });
  // One changed file, before and after, for the diff beside the sidebar.
  ipcMain.handle(
    "git:diff",
    async (event, file: unknown, side: unknown, repo: unknown, chat: unknown): Promise<FileDiff> => {
      const at = await placeOf(event.sender, repo, chat);
      if (at === null) return { kind: "failed", error: noPlace(chat) };
      if (!isText(file) || (side !== "staged" && side !== "unstaged"))
        return { kind: "failed", error: "git:diff needs a file and a side" };
      return readFileDiff(at.run, at.path, file, side);
    },
  );
  // A commit picked in the graph, and one of the files it changed.
  ipcMain.handle(
    "git:commitDetails",
    async (event, hash: unknown, repo: unknown): Promise<CommitDetails | null> => {
      const path = await windowRepo(event.sender, repo);
      return path === null || !isText(hash) ? null : readCommit(runGit, path, hash);
    },
  );
  ipcMain.handle(
    "git:commitDiff",
    async (event, hash: unknown, file: unknown, repo: unknown): Promise<FileDiff> => {
      const path = await windowRepo(event.sender, repo);
      if (path === null) return { kind: "failed", error: "This window has no such repository." };
      if (!isText(hash) || !isText(file))
        return { kind: "failed", error: "git:commitDiff needs a commit and a file" };
      return readCommitDiff(runGit, path, hash, file);
    },
  );
  const isPaths = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
  for (const action of ["stage", "unstage"] as const) {
    ipcMain.handle(
      `git:${action}`,
      async (event, paths: unknown, repo: unknown, chat: unknown): Promise<SyncResult> => {
        const at = await placeOf(event.sender, repo, chat);
        if (at === null) return { ok: false, error: noPlace(chat) };
        if (!isPaths(paths)) return { ok: false, error: `git:${action} needs the files` };
        return at.source[action](at.path, paths);
      },
    );
  }
  const isHunk = (value: unknown): value is Hunk =>
    typeof value === "object" &&
    value !== null &&
    isText((value as Hunk).header) &&
    isText((value as Hunk).id);
  for (const action of ["stageHunk", "unstageHunk"] as const) {
    ipcMain.handle(
      `git:${action}`,
      async (event, file: unknown, hunk: unknown, repo: unknown, chat: unknown): Promise<SyncResult> => {
        const at = await placeOf(event.sender, repo, chat);
        if (at === null) return { ok: false, error: noPlace(chat) };
        if (!isText(file) || !isHunk(hunk))
          return { ok: false, error: `git:${action} needs a file and a hunk` };
        return at.source[action](at.path, file, hunk);
      },
    );
  }
  ipcMain.handle(
    "git:discard",
    async (event, file: unknown, repo: unknown, chat: unknown): Promise<SyncResult> => {
      const at = await placeOf(event.sender, repo, chat);
      if (at === null) return { ok: false, error: noPlace(chat) };
      if (!isText(file)) return { ok: false, error: "git:discard needs a file" };
      return at.source.discard(at.path, file);
    },
  );
  ipcMain.handle(
    "git:commit",
    async (event, message: unknown, repo: unknown, chat: unknown, seen: unknown): Promise<SyncResult> => {
      const at = await placeOf(event.sender, repo, chat);
      if (at === null) return { ok: false, error: noPlace(chat) };
      if (typeof message !== "string") return { ok: false, error: "git:commit needs a message" };
      return at.source.commit(at.path, message, isSeen(seen) ? seen : undefined);
    },
  );
  // What a merge or a rebase left in conflict there, and each way out of it.
  ipcMain.handle("git:conflicts", async (event, repo: unknown, chat: unknown): Promise<ConflictState | null> => {
    const at = await placeOf(event.sender, repo, chat);
    return at === null ? null : at.conflicts.read(at.path);
  });
  ipcMain.handle(
    "git:conflictedFile",
    async (event, file: unknown, repo: unknown, chat: unknown): Promise<ConflictedFileResult> => {
      const at = await placeOf(event.sender, repo, chat);
      if (at === null) return { kind: "failed", error: noPlace(chat) };
      if (!isText(file)) return { kind: "failed", error: "git:conflictedFile needs a file" };
      return at.conflicts.file(at.path, file);
    },
  );
  ipcMain.handle(
    "git:chooseConflict",
    async (
      event,
      file: unknown,
      index: unknown,
      result: unknown,
      seen: unknown,
      repo: unknown,
      chat: unknown,
    ): Promise<SyncResult> => {
      const at = await placeOf(event.sender, repo, chat);
      if (at === null) return { ok: false, error: noPlace(chat) };
      const { yours, theirs } = (seen ?? {}) as { yours?: unknown; theirs?: unknown };
      if (
        !isText(file) ||
        !Number.isInteger(index) ||
        typeof yours !== "string" ||
        typeof theirs !== "string" ||
        !(result === null || typeof result === "string")
      )
        return { ok: false, error: "git:chooseConflict needs a file, a conflict and its result" };
      return at.conflicts.choose(at.path, file, index as number, result, { yours, theirs });
    },
  );
  ipcMain.handle(
    "git:keepSide",
    async (event, file: unknown, side: unknown, repo: unknown, chat: unknown): Promise<SyncResult> => {
      const at = await placeOf(event.sender, repo, chat);
      if (at === null) return { ok: false, error: noPlace(chat) };
      if (!isText(file) || (side !== "yours" && side !== "theirs"))
        return { ok: false, error: "git:keepSide needs a file and a side" };
      return at.conflicts.keep(at.path, file, side);
    },
  );
  ipcMain.handle("git:resolveFile", async (event, file: unknown, repo: unknown, chat: unknown): Promise<SyncResult> => {
    const at = await placeOf(event.sender, repo, chat);
    if (at === null) return { ok: false, error: noPlace(chat) };
    if (!isText(file)) return { ok: false, error: "git:resolveFile needs a file" };
    return at.conflicts.resolve(at.path, file);
  });
  ipcMain.handle("git:reopenConflicts", async (event, files: unknown, repo: unknown, chat: unknown): Promise<SyncResult> => {
    const at = await placeOf(event.sender, repo, chat);
    if (at === null) return { ok: false, error: noPlace(chat) };
    if (!isPaths(files)) return { ok: false, error: "git:reopenConflicts needs the files" };
    return at.conflicts.reopen(at.path, files);
  });
  for (const [channel, action] of [["git:finishMerge", "finish"], ["git:abortMerge", "abort"]] as const) {
    ipcMain.handle(channel, async (event, repo: unknown, chat: unknown): Promise<SyncResult> => {
      const at = await placeOf(event.sender, repo, chat);
      return at === null ? { ok: false, error: noPlace(chat) } : at.conflicts[action](at.path);
    });
  }
  // Its branches, to switch, create, rename and delete; a chat's is its agents' alone.
  const branches = new Branches(source, runGit, runGitRemote);
  const owned = (sender: WebContents) => chatBranches(liveState, folderOf(sender)?.path ?? "");
  ipcMain.handle("git:branches", async (event, repo: unknown): Promise<BranchList | null> => {
    const path = await windowRepo(event.sender, repo);
    return path === null ? null : branches.read(path);
  });
  ipcMain.handle("git:switchBranch", async (event, name: unknown, repo: unknown, chat: unknown): Promise<SyncResult> => {
    if (chat !== undefined) {
      const folder = folderOf(event.sender)?.path ?? "";
      return { ok: false, error: chatSwitchRefusal(liveState, folder, String(chat)) };
    }
    const path = await windowRepo(event.sender, repo);
    if (path === null) return { ok: false, error: "This window has no such repository." };
    if (!isText(name)) return { ok: false, error: "git:switchBranch needs a branch" };
    return branches.switch(path, name, owned(event.sender));
  });
  ipcMain.handle(
    "git:createBranch",
    async (event, name: unknown, from: unknown, repos: unknown): Promise<SyncResult> => {
      if (typeof name !== "string" || !(from === undefined || typeof from === "string"))
        return { ok: false, error: "git:createBranch needs a name" };
      if (repos === undefined) {
        const path = await windowRepo(event.sender, undefined);
        if (path === null) return { ok: false, error: "This window has no such repository." };
        return branches.create(path, name, from);
      }
      if (!isPaths(repos) || repos.length === 0)
        return { ok: false, error: "Pick a repository for the branch." };
      const places: { name: string; path: string }[] = [];
      for (const repo of repos) {
        const path = await windowRepo(event.sender, repo);
        if (path === null) return { ok: false, error: "This window has no such repository." };
        places.push({ name: repo, path });
      }
      return places.length === 1
        ? branches.create(places[0].path, name, from)
        : branches.createIn(places, name, from);
    },
  );
  ipcMain.handle(
    "git:renameBranch",
    async (event, name: unknown, to: unknown, repo: unknown): Promise<SyncResult> => {
      const path = await windowRepo(event.sender, repo);
      if (path === null) return { ok: false, error: "This window has no such repository." };
      if (!isText(name) || typeof to !== "string")
        return { ok: false, error: "git:renameBranch needs a branch and a name" };
      return branches.rename(path, name, to, owned(event.sender));
    },
  );
  ipcMain.handle("git:onlyOnBranch", async (event, name: unknown, repo: unknown): Promise<number | null> => {
    const path = await windowRepo(event.sender, repo);
    return path === null || !isText(name) ? null : branches.onlyOn(path, name);
  });
  ipcMain.handle(
    "git:deleteBranch",
    async (event, name: unknown, head: unknown, repo: unknown): Promise<SyncResult> => {
      const path = await windowRepo(event.sender, repo);
      if (path === null) return { ok: false, error: "This window has no such repository." };
      if (!isText(name) || !isText(head))
        return { ok: false, error: "git:deleteBranch needs a branch and its last commit" };
      return branches.remove(path, name, head, owned(event.sender));
    },
  );
  // A chat's worktree in the Finder, by its branch: never a path from the page.
  ipcMain.handle("git:showWorktree", async (event, branch: unknown, repo: unknown): Promise<SyncResult> => {
    const path = await windowRepo(event.sender, repo);
    if (path === null) return { ok: false, error: "This window has no such repository." };
    if (!isText(branch)) return { ok: false, error: "git:showWorktree needs a branch" };
    const worktree = await worktreeOf(runGit, path, branch);
    if (worktree === null) return { ok: false, error: `${branch} has no worktree now.` };
    shell.showItemInFolder(worktree);
    return { ok: true };
  });
  // Its stashes; `git:source` lists them.
  const stashes = new Stashes(source, runGit, runGitRemote);
  ipcMain.handle("git:stash", async (event, repo: unknown): Promise<SyncResult> => {
    const path = await windowRepo(event.sender, repo);
    if (path === null) return { ok: false, error: "This window has no such repository." };
    return stashes.push(path);
  });
  for (const action of ["apply", "drop"] as const) {
    ipcMain.handle(`git:${action}Stash`, async (event, hash: unknown, repo: unknown): Promise<SyncResult> => {
      const path = await windowRepo(event.sender, repo);
      if (path === null) return { ok: false, error: "This window has no such repository." };
      if (!isText(hash)) return { ok: false, error: `git:${action}Stash needs a stash` };
      return stashes[action](path, hash);
    });
  }
  // Its open pull requests, from the host of its origin remote; a failure is part of the answer.
  // The host: the user's sign-in, or recorded responses in an end-to-end run.
  const forge = recordedForge(process.env) ?? cliForge;
  // What agentd knows of a commit's checks; nothing of a service that isn't running.
  const known = (head: string) => serviceChecks(stopLive === null ? null : liveState, head);
  const pulls = new PullReader({ run: runGit, forge, now: Date.now, known });
  ipcMain.handle(
    "git:pulls",
    async (_event, project: unknown, repo: unknown, fresh: unknown): Promise<PullsResult> => {
      const found = await projectRepo(project, repo);
      if (found === null) return { ok: false, error: noRepo(project, repo) };
      if (fresh === true) pulls.forget(found.path);
      return pulls.read(found.path);
    },
  );
  // One of the branch just pushed from your checkout.
  ipcMain.handle(
    "git:openBranchPull",
    async (event, pull: unknown, repo: unknown): Promise<NewPullResult> => {
      const path = await windowRepo(event.sender, repo);
      if (path === null) return { ok: false, error: "This window has no such repository." };
      const { base, title, body } = (pull ?? {}) as Record<string, unknown>;
      if (!isText(base) || !isText(title) || typeof body !== "string")
        return { ok: false, error: "git:openBranchPull needs a base and a title" };
      const result = await openBranchPull({ run: runGit, forge }, path, { base, title, body });
      if (result.ok) pulls.forget(path);
      return result;
    },
  );
  // The checks of its other pushed branches.
  ipcMain.handle(
    "git:branchChecks",
    async (_event, project: unknown, repo: unknown): Promise<BranchChecks> => {
      const found = await projectRepo(project, repo);
      return found === null ? {} : pulls.branchChecks(found.path);
    },
  );
  // Review with agents starts its task through agentd.
  const reviewDeps: ReviewDeps = {
    run: runGit,
    forge,
    now: Date.now,
    async spawn(body) {
      const reply = (await agentd.call("POST", "/api/agents", body)) as { agent_id?: unknown };
      if (!isText(reply?.agent_id)) throw new Error("The service gave no agent id");
      return { agent_id: reply.agent_id };
    },
  };
  const issueNumber = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value > 0;
  // The project's pull requests that wait for the user's review, and Review with agents: the
  // pull request's head fetched and the read-only review team started on it.
  const reviewRequests = new ReviewRequestReader({ run: runGit, forge, now: Date.now });
  ipcMain.handle(
    "git:reviewRequests",
    async (_event, project: unknown, repo: unknown): Promise<ReviewRequestsResult> => {
      const found = await projectRepo(project, repo);
      if (found === null) return { ok: false, error: noRepo(project, repo) };
      return reviewRequests.read(found.path);
    },
  );
  ipcMain.handle(
    "git:startReview",
    async (_event, project: unknown, number: unknown, repo: unknown): Promise<StartReviewResult> => {
      const found = await projectRepo(project, repo);
      if (found === null) return { ok: false, error: noRepo(project, repo) };
      if (!issueNumber(number)) return { ok: false, error: "git:startReview needs a number" };
      return startReview(reviewDeps, found.path, project as string, number, named(repo));
    },
  );
  // Open as chat: a pull request opened outside the app fetched into a local branch, which New
  // chat starts from.
  ipcMain.handle(
    "git:openPull",
    async (_event, project: unknown, number: unknown, repo: unknown): Promise<PullChatResult> => {
      const found = await projectRepo(project, repo);
      if (found === null) return { ok: false, error: noRepo(project, repo) };
      if (!issueNumber(number)) return { ok: false, error: "git:openPull needs a number" };
      return checkoutPull(reviewDeps, found.path, number);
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
  const reviewRepo = async (agentId: unknown) => {
    const review = isText(agentId) ? reviewTaskOf(liveState, agentId) : null;
    const found = review && (await projectRepo(review.project, review.repo));
    return review && found ? { path: found.path, review } : null;
  };
  const NO_REVIEW = { ok: false, error: "This agent's task is not a review." } as const;
  ipcMain.handle("git:reviewDraft", async (_event, agentId: unknown): Promise<ReviewDraftResult> => {
    const repo = await reviewRepo(agentId);
    return repo === null ? NO_REVIEW : readDraft(draftDeps, repo.path, repo.review);
  });
  ipcMain.handle(
    "git:submitReview",
    async (_event, agentId: unknown, submission: unknown): Promise<SubmitReviewResult> => {
      const repo = await reviewRepo(agentId);
      if (repo === null) return NO_REVIEW;
      return submitDraft(draftDeps, repo.path, repo.review, submission);
    },
  );
  // The pull request of an agent's task: its project and branch come from the live state, so
  // the renderer names only the agent, and which repository in a folder of several.
  const pullView = new PullViewReader({ run: runGit, forge, now: Date.now });
  const taskRepo = async (agentId: unknown, repo: unknown) => {
    const task = isText(agentId) ? taskBranch(liveState, agentId, named(repo)) : null;
    const found = task && (await projectRepo(task.project, task.repo));
    return task && found ? { path: found.path, branch: task.branch } : null;
  };
  const NO_TASK = {
    ok: false,
    error: "This agent's task has no branch, so no pull request.",
  } as const;
  ipcMain.handle("git:pull", async (_event, agentId: unknown, of: unknown): Promise<PullViewResult> => {
    const repo = await taskRepo(agentId, of);
    return repo === null ? NO_TASK : pullView.read(repo.path, repo.branch);
  });
  ipcMain.handle(
    "git:checkLog",
    async (_event, agentId: unknown, checkId: unknown, of: unknown): Promise<CheckLogResult> => {
      const repo = await taskRepo(agentId, of);
      if (repo === null) return NO_TASK;
      if (!isText(checkId)) return { ok: false, error: "git:checkLog needs a check" };
      return pullView.checkLog(repo.path, checkId);
    },
  );
  // The user's reply to a comment of that pull request, posted as them, and resolving a thread.
  ipcMain.handle(
    "git:reply",
    async (
      _event,
      agentId: unknown,
      threadId: unknown,
      body: unknown,
      of: unknown,
    ): Promise<PostResult> => {
      const repo = await taskRepo(agentId, of);
      if (repo === null) return NO_TASK;
      if (!isText(threadId) || !isText(body)) {
        return { ok: false, error: "git:reply needs a thread and a text" };
      }
      return pullView.reply(repo.path, repo.branch, threadId, body);
    },
  );
  ipcMain.handle(
    "git:resolve",
    async (_event, agentId: unknown, threadId: unknown, of: unknown): Promise<PostResult> => {
      const repo = await taskRepo(agentId, of);
      if (repo === null) return NO_TASK;
      if (!isText(threadId)) return { ok: false, error: "git:resolve needs a thread" };
      return pullView.resolve(repo.path, repo.branch, threadId);
    },
  );
  // Merging it, as the user, who confirmed it: no agent reaches this.
  ipcMain.handle(
    "git:merge",
    async (_event, agentId: unknown, headSha: unknown, of: unknown): Promise<PostResult> => {
      const repo = await taskRepo(agentId, of);
      if (repo === null) return NO_TASK;
      if (!isText(headSha)) return { ok: false, error: "git:merge needs the head it merges" };
      const result = await pullView.merge(repo.path, repo.branch, headSha);
      pulls.forget(repo.path);
      return result;
    },
  );
  // A reviewer's suggested change, written into the task's worktree as the live state gives it.
  ipcMain.handle(
    "git:applySuggestion",
    async (
      _event,
      agentId: unknown,
      threadId: unknown,
      commentId: unknown,
      index: unknown,
      of: unknown,
    ): Promise<PostResult> => {
      const task = isText(agentId) ? taskWorktree(liveState, agentId, named(of)) : null;
      const found = task && (await projectRepo(task.project, task.repo));
      if (task === null || !found) return NO_TASK;
      if (!isText(threadId) || !isText(commentId) || !Number.isInteger(index)) {
        return { ok: false, error: "git:applySuggestion needs a thread, a comment and a block" };
      }
      return pullView.applySuggestion(found.path, task, threadId, commentId, index as number);
    },
  );
  // The pull requests of the open folders' repos, looked at about once a minute: a window hears
  // which of its branches' changed, and when the host's rate limit delays that.
  const sync = new FolderSync({
    run: runGit,
    forge,
    now: Date.now,
    known,
    open: () => windows.all().flatMap((window) => windows.folderOf(window)?.path ?? []),
    repos: async (folder) => (await findRepos(folder)).map((repo) => repo.path),
    changed(folders, path, branches) {
      pulls.forget(path);
      for (const folder of folders)
        tell(windows.windowOf(folder), "git:pullsChanged", branches);
    },
    status: (folder, status) => tell(windows.windowOf(folder), "git:syncStatus", status),
  });
  ipcMain.handle(
    "git:syncStatus",
    (event): SyncStatus => sync.status(folderOf(event.sender)?.path ?? ""),
  );
  const syncTimer = setInterval(() => void sync.poll(), SYNC_TICK_MS);

  // The terminals, in the agents' worktrees as the live state gives them: never a path from
  // the renderer.
  fixSpawnHelper();
  // A window has its folder's terminals. An agent's folder is kept once known, so its terminal
  // stays when the live state no longer has the agent.
  const agentFolders = new Map<string, string>();
  const terminalsIn = (list: TerminalInfo[], folder: Folder | null) =>
    list.filter(({ agentId }) => {
      const path = folderOfAgent(liveState, agentId) ?? agentFolders.get(agentId);
      if (path !== undefined) agentFolders.set(agentId, path);
      return folder !== null && path === folder.path;
    });
  const terminals = new TerminalManager(terminalDeps, (id) => findAgent(liveState, id), agentd, {
    data: (id, chunk) => broadcast("terminal:data", id, chunk),
    changed: (list) => {
      for (const window of windows.all()) {
        tell(window, "terminal:changed", terminalsIn(list, windows.folderOf(window)));
      }
    },
  });
  // A new agent's worktree may not be there yet: it waits a little for it. The answer is a
  // value, as an error thrown in a handler reaches the renderer wrapped in Electron's words.
  ipcMain.handle("terminal:open", async (_event, agentId: unknown, another: unknown, repo: unknown) => {
    try {
      if (!isText(agentId)) throw new Error("terminal:open needs an agent");
      return { ok: true, data: await terminals.open(agentId, another === true, isText(repo) ? repo : null) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  // The project's run commands: agentd says what they are, only once you confirmed them.
  ipcMain.handle("terminal:run", async (_event, agentId: unknown) => {
    try {
      if (!isText(agentId)) throw new Error("terminal:run needs an agent");
      return { ok: true, data: await terminals.run(agentId) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle("terminal:restart", async (_event, id: unknown) => {
    try {
      if (!isText(id)) throw new Error("terminal:restart needs a terminal");
      return { ok: true, data: await terminals.restart(id) };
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
  ipcMain.handle("terminal:list", (event) => terminalsIn(terminals.list(), folderOf(event.sender)));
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

  // Each call is on the previews of the window's folder. A failure comes back as a value, as for
  // agentd:call: a URL the preview won't open, say.
  const preview = (channel: string, run: (tabs: PreviewManager, ...args: unknown[]) => unknown) =>
    ipcMain.handle(`preview:${channel}`, async (event, ...args: unknown[]) => {
      try {
        const folder = folderOf(event.sender);
        if (folder === null) throw new Error("open a folder first");
        return { ok: true, data: (await run(previews.of(folder.path), ...args)) ?? null };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    });
  const tabId = (id: unknown): string => {
    if (!isText(id)) throw new Error("a preview call needs a tab id");
    return id;
  };
  preview("list", (tabs) => tabs.list());
  preview("open", (tabs, worktree, url) => {
    if (!isText(worktree) || (url != null && !isText(url))) {
      throw new Error("preview:open needs a worktree, and a URL or nothing");
    }
    return tabs.open(worktree, url ?? undefined);
  });
  preview("navigate", (tabs, id, url) => {
    if (!isText(url)) throw new Error("preview:navigate needs a URL");
    tabs.navigate(tabId(id), url);
  });
  preview("back", (tabs, id) => tabs.back(tabId(id)));
  preview("forward", (tabs, id) => tabs.forward(tabId(id)));
  preview("reload", (tabs, id) => tabs.reload(tabId(id)));
  preview("select", (tabs, id) => tabs.select(tabId(id)));
  preview("close", (tabs, id) => tabs.close(tabId(id)));
  preview("pick", (tabs, id) => tabs.pick(tabId(id)));
  preview("still", (tabs, id) => tabs.still(tabId(id)));
  preview("redraw", (tabs, id, rect, device) =>
    tabs.redraw(tabId(id), asRect(rect), asSize(device)),
  );
  preview("cancelPick", (tabs) => tabs.cancelPick());
  preview("log", (tabs, id) => tabs.log(tabId(id)));
  preview("clearLog", (tabs, id) => tabs.clearLog(tabId(id)));
  // Only from the window, which is yours: an agent never shares a tab with itself.
  const agentId = (agent: unknown): string => {
    if (!isText(agent) || agent === "") throw new Error("share a tab with an agent's id");
    return agent;
  };
  preview("share", (tabs, id, agent) => tabs.share(tabId(id), agentId(agent)));
  preview("unshare", (tabs, id, agent) => tabs.unshare(tabId(id), agentId(agent)));
  preview("place", (tabs, rect, device) => tabs.place(asRect(rect), asSize(device)));
  preview("hide", (tabs) => tabs.hide());
  preview("external", (_tabs, url) => shell.openExternal(localPage(url)));

  // A chat that is ready to test: its run commands and its page (readyPreviews.ts).
  const readyPreviews = new ReadyPreviews({
    state: () => liveState,
    run: (id) => terminals.run(id),
    previews: (id) => {
      const folder = folderOfAgent(liveState, id);
      return folder === null || windows.windowOf(folder) === null ? null : previews.of(folder);
    },
    isPage: servesPage,
    wait: (ms) => new Promise((done) => setTimeout(done, ms)),
    startedAt: Date.now(),
  });
  ipcMain.handle("preview:start", async (event, chatId: unknown) => {
    try {
      const folder = folderOf(event.sender)?.path;
      if (!isText(chatId) || folder === undefined || folderOfAgent(liveState, chatId) !== folder) {
        throw new Error("preview:start needs a chat of the window's folder");
      }
      await readyPreviews.start(chatId);
      return { ok: true, data: null };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  const openWindow = (): BrowserWindow => {
    const opened = createWindow();
    windows.add(opened);
    opened.on("focus", () => windows.used(opened));
    // In full screen macOS hides the window's buttons, so the top bar needs no room for them.
    opened.on("enter-full-screen", () => tell(opened, "folder:fullScreen", true));
    opened.on("leave-full-screen", () => tell(opened, "folder:fullScreen", false));
    // A reload starts the page on its default view, without the Preview panel that placed the
    // folder's tab: the tab waits offstage until a panel places it again (#602).
    opened.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
      const folder = windows.folderOf(opened);
      if (isMainFrame && !isSameDocument && folder) previews.hide(folder.path);
    });
    opened.on("closed", () => {
      // The folder's tabs go with its window, and so does the hidden window they wait in. With
      // the last window go all of them: a hidden window would keep the app from quitting.
      const folder = windows.folderOf(opened);
      windows.remove(opened);
      if (folder) {
        previews.close(folder.path);
        trackers.unwatch(folder.path).catch((error) => console.error("trackers:", error));
      }
      if (windows.all().length === 0) previews.closeAll();
    });
    return opened;
  };

  // Open Folder (folders.ts): from the welcome screen, or File > Open Folder….
  const recents = new RecentFolders(home);
  const serviceReady = () =>
    new Promise<void>((done, fail) => {
      const settled = ({ state, error }: ServiceStatus): boolean => {
        if (state === "running") done();
        else if (state === "error") fail(new Error(error ?? "The service is not running."));
        else return false;
        return true;
      };
      if (settled(supervisor.current)) return;
      const stop = supervisor.onStatus((status) => {
        if (settled(status)) stop();
      });
    });
  const opener = new FolderOpener({
    ...folderSystem,
    ready: serviceReady,
    async projects() {
      const state = (await agentd.call("GET", "/api/state")) as {
        projects?: { name: string; path: string }[];
      } | null;
      return state?.projects ?? [];
    },
    register: (path, name) => agentd.addProject(path, name),
  });
  /** Shows the folder: in the window it is open in, in `from` when that has none, else in a new
   *  one. */
  const showFolder = async (
    from: BrowserWindow | null,
    outcome: OpenOutcome,
  ): Promise<OpenResult> => {
    if (!outcome.ok) return { state: "refused", error: outcome.error };
    if (from?.isDestroyed()) return { state: "cancelled" }; // closed while it waited
    const { folder } = outcome;
    // A list that can't be saved is no reason not to open the folder.
    await recents.add(folder.path).catch((error) => console.error("recent folders:", error));
    const open = windows.windowOf(folder.path);
    if (open) {
      bringForward(open);
      // The welcome window it was asked for in has nothing left to show.
      if (from && from !== open && windows.all().includes(from) && !windows.folderOf(from)) {
        from.close();
      }
      return { state: "opened" };
    }
    const target = from && windows.all().includes(from) && !windows.folderOf(from) ? from : null;
    const window = target ?? openWindow();
    windows.assign(window, folder);
    tell(window, "folder:changed", folder);
    trackers.watch(folder.path).catch((error) => console.error("trackers:", error));
    return { state: "opened" };
  };
  const pickFolder = async (
    from: BrowserWindow | null,
    title = "Open Folder",
    buttonLabel = "Open",
  ): Promise<string | null> => {
    const options: OpenDialogOptions = {
      title,
      buttonLabel,
      properties: ["openDirectory", "createDirectory"],
    };
    const { canceled, filePaths } = from
      ? await dialog.showOpenDialog(from, options)
      : await dialog.showOpenDialog(options);
    return canceled ? null : (filePaths[0] ?? null);
  };
  ipcMain.handle(
    "folder:isFullScreen",
    (event) => BrowserWindow.fromWebContents(event.sender)?.isFullScreen() ?? false,
  );
  ipcMain.handle("folder:current", (event) => folderOf(event.sender));
  ipcMain.handle(
    "folder:recent",
    // Without the service, nothing is known to be at work.
    async (): Promise<ShownFolder[]> =>
      shownFolders(await recents.list(), stopLive === null ? null : liveState, homedir()),
  );
  ipcMain.handle("folder:pick", async (event): Promise<OpenResult> => {
    const from = BrowserWindow.fromWebContents(event.sender);
    const path = await pickFolder(from);
    if (path === null) return { state: "cancelled" };
    return showFolder(from, await opener.open(path));
  });
  ipcMain.handle("folder:openRecent", async (event, path: unknown): Promise<OpenResult> => {
    const known = (await recents.list()).find((folder) => folder.path === path);
    if (!known) return { state: "refused", error: "Not a recent folder." };
    if (!(await folderSystem.isDirectory(known.path))) await recents.remove(known.path);
    const from = BrowserWindow.fromWebContents(event.sender);
    return showFolder(from, await opener.open(known.path));
  });
  // Clone repository… and New project (newFolder.ts). What was typed is checked before the picker.
  const newFolderDeps: NewFolderDeps = {
    ...newFolderSystem,
    git: folderSystem.git,
    open: (path) => opener.open(path),
  };
  ipcMain.handle("folder:clone", async (event, url: unknown): Promise<OpenResult> => {
    const source = isText(url) ? url : "";
    const checked = checkCloneUrl(source);
    if (!checked.ok) return { state: "refused", error: checked.error };
    const from = BrowserWindow.fromWebContents(event.sender);
    const parent = await pickFolder(from, `Clone ${checked.name} into`, "Clone Here");
    if (parent === null) return { state: "cancelled" };
    return showFolder(from, await cloneRepository(newFolderDeps, source, parent));
  });
  // Where macOS lets an app read a folder it was refused (NoGit.tsx).
  ipcMain.handle("folder:openPrivacy", () =>
    shell.openExternal(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
    ),
  );
  ipcMain.handle(
    "folder:create",
    async (event, name: unknown, withGit: unknown): Promise<OpenResult> => {
      const checked = checkProjectName(isText(name) ? name : "");
      if (!checked.ok) return { state: "refused", error: checked.error };
      const from = BrowserWindow.fromWebContents(event.sender);
      const parent = await pickFolder(from, `Create ${checked.name} in`, "Create Here");
      if (parent === null) return { state: "cancelled" };
      return showFolder(
        from,
        await createProject(newFolderDeps, checked.name, withGit === true, parent),
      );
    },
  );
  // The folder's files, for the command palette (files.ts). A failure comes back as a value, as
  // for agentd's routes.
  const inFolder = async (sender: WebContents, read: (folder: string) => Promise<unknown>) => {
    try {
      const folder = folderOf(sender);
      if (folder === null) throw new Error("This window has no folder.");
      return { ok: true, data: await read(folder.path) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };
  ipcMain.handle("folder:files", (event) =>
    inFolder(event.sender, (folder) => listFiles(runGit, folder)),
  );
  ipcMain.handle("folder:readFile", (event, path: unknown) =>
    inFolder(event.sender, (folder) => {
      if (!isText(path)) throw new Error("folder:readFile needs a path");
      return readText(folder, path);
    }),
  );
  /** The window a menu command is about: the one in front, else the one used last. */
  const frontWindow = (): BrowserWindow | null => {
    const focused = BrowserWindow.getFocusedWindow();
    return focused && windows.all().includes(focused) ? focused : windows.lastWindow();
  };
  const messageBox = (window: BrowserWindow | null, options: MessageBoxOptions) =>
    window && !window.isDestroyed()
      ? dialog.showMessageBox(window, options)
      : dialog.showMessageBox(options);
  // From the menu, a refusal is a dialog: the window in front may not be a welcome screen.
  const openFromMenu = async () => {
    const from = frontWindow();
    const path = await pickFolder(from);
    if (path === null) return;
    const result = await showFolder(from, await opener.open(path));
    if (result.state === "refused") {
      await messageBox(from, { type: "warning", message: result.error, buttons: ["OK"] });
    }
  };

  // The page hears ⌘K, ⌘N and ⌘, itself while it has the keyboard; from the menu they also
  // work while a preview's page has it.
  const toPage = (channel: "folder:palette" | "folder:newChat" | "folder:settings") => () => {
    const window = frontWindow();
    if (window === null || window.isDestroyed()) return;
    window.webContents.focus();
    tell(window, channel);
  };

  supervisor.onStatus((status) => {
    broadcast("service:status", status);
    if (status.state === "running" && stopLive === null) {
      stopLive = agentd.live((state) => {
        liveState = state;
        terminals.closeCommands((id) => agentGone(state, id));
        readyPreviews.update();
        for (const window of windows.all()) {
          tell(window, "agentd:state", folderState(state, windows.folderOf(window)?.path ?? null));
        }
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
    const { response } = await messageBox(frontWindow(), options);
    if (url && response === 0) await shell.openExternal(url);
  };
  // The packaged app's `cuadrilla` command on the PATH (cliTool.ts).
  const installCli = async (cli: string) => {
    const message = describeCliTool(await installCliTool(cliToolDeps, cli));
    await messageBox(frontWindow(), { type: "info", message, buttons: ["OK"] });
  };
  const mac = process.platform === "darwin";
  // In the app menu on a Mac, in File elsewhere.
  const settingsItem: MenuItemConstructorOptions = {
    id: "settings",
    label: "Settings…",
    accelerator: "CmdOrCtrl+,",
    click: toPage("folder:settings"),
  };
  const appMenu: MenuItemConstructorOptions = {
    role: "appMenu",
    submenu: [
      { role: "about" },
      { type: "separator" },
      settingsItem,
      { label: "Check for Updates…", click: () => void checkFromMenu() },
      ...(bundle
        ? [{ label: "Install Command Line Tool…", click: () => void installCli(bundle.cli) }]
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
  };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(mac ? [appMenu] : []),
      {
        label: "File",
        submenu: [
          {
            id: "new-chat",
            label: "New Chat",
            accelerator: "CmdOrCtrl+N",
            click: toPage("folder:newChat"),
          },
          {
            id: "open-folder",
            label: "Open Folder…",
            accelerator: "CmdOrCtrl+O",
            click: () => void openFromMenu(),
          },
          {
            id: "new-window",
            label: "New Window",
            accelerator: "CmdOrCtrl+Shift+N",
            click: () => void openWindow(),
          },
          ...(mac ? [] : [{ type: "separator" as const }, settingsItem]),
          { type: "separator" },
          { role: mac ? "close" : "quit" },
        ],
      },
      { role: "editMenu" },
      { role: "viewMenu" },
      {
        label: "Go",
        submenu: [
          {
            id: "command-palette",
            label: "Command Palette…",
            accelerator: "CmdOrCtrl+K",
            click: toPage("folder:palette"),
          },
        ],
      },
      { role: "windowMenu" },
    ]),
  );
  if (checksAtLaunch(process.env, app.isPackaged)) void releases.check();

  app.on("activate", () => {
    if (windows.all().length === 0) openWindow();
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
    clearInterval(syncTimer);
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
