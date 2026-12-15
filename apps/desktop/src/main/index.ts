// Electron's main process: the window, and supervision of the Python service (ADR 0002).

import { join, resolve } from "node:path";

import { app, BrowserWindow, ipcMain } from "electron";

import { LayoutStore } from "./layouts";
import { ServiceSupervisor } from "./service";
import { serviceSettings } from "./settings";
import { homeDigest, systemDeps } from "./system";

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
  supervisor.onStatus((status) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send("service:status", status);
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
