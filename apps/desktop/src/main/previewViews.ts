// The real dependencies of the preview (previews.ts): a `WebContentsView` per tab, in a
// persistent session per worktree, on the app's window or a hidden one. Apart from system.ts,
// which the tests load, because this needs Electron.

import { mkdirSync } from "node:fs";

import type { Cdp } from "@openfleet/browser-tools";
import {
  BrowserWindow,
  session,
  WebContentsView,
  type BaseWindow,
  type Session,
  type WebContents,
} from "electron";

import { type Shot, untilShot } from "./capture";
import {
  BACKGROUND_SIZE,
  type PreviewDeps,
  type PreviewEvents,
  type PreviewTab,
  type PreviewView,
} from "./previews";

const prepared = new WeakSet<Session>();

/** Each open view's events, by its `webContents` id: a session's requests are told to the tab
 *  that made them. */
const viewEvents = new Map<number, PreviewEvents>();

interface WebRequest {
  id: number;
  method: string;
  url: string;
  resourceType: string;
  timestamp: number;
  webContentsId?: number;
}

const requestOf = ({ id, method, url, resourceType, timestamp }: WebRequest) => ({
  id,
  method,
  url,
  type: resourceType,
  timestamp,
});

/** The session kept in `dir`, which grants a preview no permission: no camera, microphone,
 *  location, notifications or the like for whatever page a tab shows. Its requests go to their
 *  tabs' network logs; the listeners only watch, so no request waits for them. */
function previewSession(dir: string): Session {
  mkdirSync(dir, { recursive: true });
  const ses = session.fromPath(dir);
  if (!prepared.has(ses)) {
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    const to = (details: WebRequest) =>
      details.webContentsId === undefined ? undefined : viewEvents.get(details.webContentsId);
    ses.webRequest.onSendHeaders((details) => to(details)?.requestStarted(requestOf(details)));
    // A redirect ends one hop; the next hop starts again under the same id.
    ses.webRequest.onBeforeRedirect((details) =>
      to(details)?.requestEnded({ ...requestOf(details), status: details.statusCode }),
    );
    ses.webRequest.onCompleted((details) =>
      to(details)?.requestEnded({ ...requestOf(details), status: details.statusCode }),
    );
    ses.webRequest.onErrorOccurred((details) =>
      to(details)?.requestEnded({ ...requestOf(details), error: details.error }),
    );
    prepared.add(ses);
  }
  return ses;
}

/** How long a screenshot may take. */
const CAPTURE_TIMEOUT_MS = 15_000;

/** `work`, or a failure saying what didn't answer in time. */
async function inTime<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_done, fail) => {
    timer = setTimeout(() => fail(new Error(`${what} didn't answer in time`)), CAPTURE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** How long a screenshot waits for a page's frame: a page that has loaded may not have painted
 *  yet, the more so in the hidden window. */
const FRAME_RETRY = { withinMs: 5_000, everyMs: 250 };
/** Every so many failed tries, the view is given a new window. */
const RENEW_EVERY = 4;

/** Electron's capture, else CDP's; what went wrong with each when neither gives an image. */
async function captureOnce(contents: WebContents, cdp: () => Promise<unknown>): Promise<Shot> {
  const failures: string[] = [];
  const why = (error: unknown) => (error instanceof Error ? error.message : String(error));
  try {
    const image = await inTime(contents.capturePage(), "capturePage");
    if (!image.isEmpty()) return { data: image.toPNG().toString("base64") };
    failures.push("capturePage gave an empty image");
  } catch (error) {
    failures.push(why(error));
  }
  try {
    const shot = (await inTime(cdp(), "Page.captureScreenshot")) as { data?: unknown };
    if (typeof shot.data === "string" && shot.data !== "") return { data: shot.data };
    failures.push("Page.captureScreenshot gave no data");
  } catch (error) {
    failures.push(`Page.captureScreenshot: ${why(error)}`);
  }
  return { failures };
}

class ElectronView implements PreviewView {
  readonly view: WebContentsView;
  /** The window the view is in: the app's, while it is shown, or the offstage one. */
  parent: BaseWindow | null = null;
  private pending: Promise<void> = Promise.resolve();
  private attached: Cdp | null = null;

  /** `renew` gives the view a new window to draw in when its own has stopped drawing. */
  constructor(
    dir: string,
    events: PreviewEvents,
    private readonly renew: (view: ElectronView) => void,
  ) {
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
    viewEvents.set(contents.id, events);
    contents.on("console-message", ({ level, message, sourceId, lineNumber }) =>
      events.console({ level, message, source: sourceId, line: lineNumber }),
    );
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
      send: (method, params) =>
        // CDP's screenshot needs the page on screen, and hangs or fails for a hidden one on
        // some systems (Linux). Electron's capture renders a hidden page for the purpose, as
        // long as it is in a window (the offstage one, below).
        method === "Page.captureScreenshot"
          ? untilShot(
              () => captureOnce(contents, () => debug.sendCommand(method, params)),
              (failed) => this.repaint(failed),
              FRAME_RETRY,
            )
          : debug.sendCommand(method, params),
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
  /** Makes the page draw a frame for a screenshot that got none. A hidden page that has
   *  drawn once draws nothing new by itself: invalidating asks for a frame. A window made
   *  before the GPU process gave up and Chromium fell back to software (under xvfb) may never
   *  draw again, so every so often the view gets a new window too. */
  private repaint(failed: number): void {
    const contents = this.view.webContents;
    if (contents.isDestroyed()) return;
    contents.invalidate();
    if (failed % RENEW_EVERY === 0) this.renew(this);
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
  async capture(rect: { x: number; y: number; width: number; height: number }) {
    const image = await inTime(this.view.webContents.capturePage(rect), "capturePage");
    return image.isEmpty() ? null : new Uint8Array(image.toPNG());
  }
  /** Moves the view into `window`, out of the one it was in. */
  moveTo(window: BaseWindow | null): void {
    if (this.parent === window) return;
    if (this.parent && !this.parent.isDestroyed()) {
      this.parent.contentView.removeChildView(this.view);
    }
    this.parent = window && !window.isDestroyed() ? window : null;
    this.parent?.contentView.addChildView(this.view);
  }
  close(): void {
    viewEvents.delete(this.view.webContents.id);
    this.moveTo(null);
    this.view.webContents.close();
  }
}

export interface ElectronPreviewDeps extends PreviewDeps {
  /** Closes the offstage window, once the tabs are closed. */
  dispose(): void;
}

/** The preview's dependencies on `window`; `changed` gets the tabs after every change, and
 *  `logged` the id of a tab whose console or network log changed.
 *
 *  A tab that isn't shown lives in an offstage window: hidden, the size an agent's tab renders
 *  at. Without a window a page has nothing to render into on some systems (Linux), so an agent
 *  couldn't screenshot its tab in the background. */
export function previewDeps(
  window: () => BaseWindow | null,
  changed: (tabs: PreviewTab[]) => void,
  logged: (id: string) => void,
): ElectronPreviewDeps {
  let offstage: BrowserWindow | null = null;
  const views = new Set<ElectronView>();
  const stage = (): BrowserWindow => {
    if (offstage === null || offstage.isDestroyed()) {
      offstage = new BrowserWindow({
        ...BACKGROUND_SIZE,
        show: false,
        paintWhenInitiallyHidden: true,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
    }
    return offstage;
  };
  /** A hidden view's new window: the offstage one is replaced, its views moved into the new
   *  one. A shown view is put back into the app's window, which gives it a new surface. */
  const renew = (view: ElectronView) => {
    const parent = view.parent;
    if (parent === null || parent.isDestroyed()) return;
    if (parent !== offstage) {
      parent.contentView.removeChildView(view.view);
      parent.contentView.addChildView(view.view);
      return;
    }
    offstage = null;
    for (const each of views) {
      if (each.view.webContents.isDestroyed()) views.delete(each);
      else if (each.parent === parent) each.moveTo(stage());
    }
    parent.destroy();
  };
  return {
    createView(dir, events) {
      const view = new ElectronView(dir, events, renew);
      views.add(view);
      view.moveTo(stage());
      return view;
    },
    show(view) {
      (view as ElectronView).moveTo(window());
    },
    hide(view) {
      (view as ElectronView).moveTo(stage());
    },
    changed,
    logged,
    dispose() {
      if (offstage && !offstage.isDestroyed()) offstage.destroy();
      offstage = null;
    },
  };
}
