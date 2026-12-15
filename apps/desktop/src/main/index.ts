// Electron's main process: the window, supervision of the Python service (ADR 0002), and the
// renderer's way to it.

import { join, resolve } from "node:path";

import { app, BrowserWindow, ipcMain } from "electron";

import { AgentdClient } from "./agentd";
import { LayoutStore } from "./layouts";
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

function broadcast(channel: string, value: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, value);
}

async function main(): Promise<void> {
  // Before the window: a development run without a temporary home and port stops here.
  const { home, port } = serviceSettings(process.env, app.isPackaged);
  await app.whenReady();
  const supervisor = new ServiceSupervisor(systemDeps, {
    port,
    home,
    homeDigest: homeDigest(home),
    // The development layout: the app in apps/desktop, the service in services/agentd.
    serviceDir: resolve(app.getAppPath(), "../../services/agentd"),
    env: process.env,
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
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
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
    supervisor.stop().finally(() => app.quit());
  });
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
