// The real dependencies of the preview (previews.ts): a `WebContentsView` per tab, in a
// persistent session per worktree, on the app's window. Apart from system.ts, which the tests
// load, because this needs Electron.

import { mkdirSync } from "node:fs";

import type { Cdp } from "@openfleet/browser-tools";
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
  private pending: Promise<void> = Promise.resolve();
  private attached: Cdp | null = null;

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
    this.pending = this.view.webContents.loadURL(url).catch(() => {});
  }
  loaded(): Promise<void> {
    return this.pending;
  }
  /** The page's DevTools protocol through `webContents.debugger`: no debugging port. */
  cdp(): Cdp {
    if (this.attached !== null) return this.attached;
    const debug = this.view.webContents.debugger;
    if (!debug.isAttached()) debug.attach("1.3");
    const contents = this.view.webContents;
    const cdp: Cdp = {
      async send(method, params) {
        if (method !== "Page.captureScreenshot") return debug.sendCommand(method, params);
        // A tab that isn't on the window has no surface to capture on some systems (Linux),
        // and CDP fails or gives nothing: then Electron's own capture, which renders a hidden
        // page for the purpose. Any CDP failure gets the fallback, as its error doesn't tell
        // "no surface" apart; when the fallback has nothing either, CDP's error is the one told.
        let failure: unknown = null;
        try {
          const shot = (await debug.sendCommand(method, params)) as { data?: string };
          if (shot.data) return shot;
        } catch (error) {
          failure = error;
        }
        const image = await contents.capturePage(undefined, { stayHidden: true });
        if (!image.isEmpty()) return { data: image.toPNG().toString("base64") };
        throw failure ?? new Error("the page gave no screenshot");
      },
      on(listener) {
        const forward = (_event: unknown, method: string, params: Record<string, unknown>) =>
          listener(method, params);
        debug.on("message", forward);
        return () => debug.off("message", forward);
      },
    };
    // Detached (the page crashed, or the tab closed): the next call attaches afresh.
    debug.once("detach", () => {
      if (this.attached === cdp) this.attached = null;
    });
    this.attached = cdp;
    return cdp;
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
