// The real dependencies of the preview (previews.ts): a `WebContentsView` per tab, in a
// persistent session per worktree, on the app's window. Apart from system.ts, which the tests
// load, because this needs Electron.

import { mkdirSync } from "node:fs";

import { session, WebContentsView, type BaseWindow, type Session } from "electron";

import type { PreviewDeps, PreviewEvents, PreviewTab, PreviewView } from "./previews";

const prepared = new WeakSet<Session>();

/** The session kept in `dir`, which grants a preview no permission: no camera, microphone,
 *  location, notifications or the like for whatever page a tab shows. */
function previewSession(dir: string): Session {
  mkdirSync(dir, { recursive: true });
  const ses = session.fromPath(dir);
  if (!prepared.has(ses)) {
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    prepared.add(ses);
  }
  return ses;
}

class ElectronView implements PreviewView {
  readonly view: WebContentsView;

  constructor(dir: string, events: PreviewEvents) {
    // No preload and no Node: the page is the app under development, not the IDE.
    this.view = new WebContentsView({
      webPreferences: {
        session: previewSession(dir),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const contents = this.view.webContents;
    contents.setWindowOpenHandler(({ url }) => {
      events.open(url);
      return { action: "deny" };
    });
    // The page's own navigations and its frames' (an iframe's too), and redirects.
    contents.on("will-frame-navigate", (event) => {
      if (!events.allowed(event.url)) event.preventDefault();
    });
    contents.on("will-redirect", (event) => {
      if (!events.allowed(event.url)) event.preventDefault();
    });
    const changed = () => events.changed();
    contents.on("did-start-loading", changed);
    contents.on("did-stop-loading", changed);
    contents.on("did-navigate", changed);
    contents.on("did-navigate-in-page", changed);
    contents.on("page-title-updated", changed);
  }

  get url(): string {
    return this.view.webContents.getURL();
  }
  get title(): string {
    return this.view.webContents.getTitle();
  }
  get loading(): boolean {
    return this.view.webContents.isLoading();
  }
  load(url: string): void {
    // A failed load shows Chromium's error page; the tab stays.
    this.view.webContents.loadURL(url).catch(() => {});
  }
  goBack(): void {
    this.view.webContents.navigationHistory.goBack();
  }
  goForward(): void {
    this.view.webContents.navigationHistory.goForward();
  }
  reload(): void {
    this.view.webContents.reload();
  }
  canGoBack(): boolean {
    return this.view.webContents.navigationHistory.canGoBack();
  }
  canGoForward(): boolean {
    return this.view.webContents.navigationHistory.canGoForward();
  }
  setBounds(rect: { x: number; y: number; width: number; height: number }): void {
    this.view.setBounds(rect);
  }
  close(): void {
    this.view.webContents.close();
  }
}

/** The preview's dependencies on `window`; `changed` gets the tabs after every change. */
export function previewDeps(
  window: () => BaseWindow | null,
  changed: (tabs: PreviewTab[]) => void,
): PreviewDeps {
  return {
    createView: (dir, events) => new ElectronView(dir, events),
    show(view) {
      window()?.contentView.addChildView((view as ElectronView).view);
    },
    hide(view) {
      const win = window();
      if (win && !win.isDestroyed()) win.contentView.removeChildView((view as ElectronView).view);
    },
    changed,
  };
}
