// Electron's main process: the window, supervision of the Python service (ADR 0002), the
// renderer's way to it, the browser preview's tabs, and the browser tools agents drive them
// with (ADR 0005).

import { join, resolve } from "node:path";

import { app, BrowserWindow, ipcMain } from "electron";

import { AgentdClient } from "./agentd";
import { startBridge } from "./browserBridge";
import { LayoutStore } from "./layouts";
import { previewDeps } from "./previewViews";
import { PreviewManager, type Rect, type Size } from "./previews";
import { ServiceSupervisor } from "./service";
import { serviceSettings } from "./settings";
import { agentdDeps, homeDigest, systemDeps } from "./system";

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
const isText = (value: unknown): value is string => typeof value === "string";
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

function broadcast(channel: string, value: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, value);
}

async function main(): Promise<void> {
  // Before the window: a development run without a temporary home and port stops here.
  const { home, port } = serviceSettings(process.env, app.isPackaged);
  await app.whenReady();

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

  const supervisor = new ServiceSupervisor(systemDeps, {
    port,
    home,
    homeDigest: homeDigest(home),
    // The development layout: the app in apps/desktop, the service in services/agentd.
    serviceDir: resolve(app.getAppPath(), "../../services/agentd"),
    // The secret goes to the service only, not into the app's own environment, which every
    // other child (a terminal, say) would inherit.
    env: { ...process.env, ...bridge.env },
  });

  ipcMain.handle("service:status", () => supervisor.current);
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
  // The live state is read while the service runs, and the last one kept for new windows.
  let liveState: unknown = null;
  let stopLive: (() => void) | null = null;
  ipcMain.handle("agentd:current", () => liveState);

  // A failure comes back as a value, as for agentd:call: a URL the preview won't open, say.
  const preview = (channel: string, run: (...args: unknown[]) => unknown) =>
    ipcMain.handle(`preview:${channel}`, (_event, ...args: unknown[]) => {
      try {
        return { ok: true, data: run(...args) ?? null };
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
    Promise.all([supervisor.stop(), bridge.close()]).finally(() => app.quit());
  });
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
