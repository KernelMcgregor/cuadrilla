// The browser preview: one view per tab, and one session per worktree, so two worktrees' apps
// never share cookies or storage. The tabs live here rather than in the renderer, which unmounts
// the Preview panel whenever another centre tab is in front. Electron is reached through
// `PreviewDeps` (the real ones are in system.ts), so the tests run without it.
//
// What a preview shows is the app under development, or whatever it links to: data, never
// trusted (spec principle 11). A tab loads only http, https and about:blank.

import { createHash } from "node:crypto";
import { isAbsolute, join } from "node:path";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

/** What a view tells its manager. */
export interface PreviewEvents {
  /** Its URL, title, loading or history changed. */
  changed(): void;
  /** The page asked for a new window. */
  open(url: string): void;
  /** Whether the page may navigate to this URL. */
  allowed(url: string): boolean;
}

/** One tab's page: a `WebContentsView` in the app. */
export interface PreviewView {
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  load(url: string): void;
  goBack(): void;
  goForward(): void;
  reload(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  setBounds(rect: Rect): void;
  close(): void;
}

export interface PreviewDeps {
  /** A view in the persistent session kept in `sessionDir`. */
  createView(sessionDir: string, events: PreviewEvents): PreviewView;
  /** Put the view on the window, or take it off. */
  show(view: PreviewView): void;
  hide(view: PreviewView): void;
  /** The tabs, after any change. */
  changed(tabs: PreviewTab[]): void;
}

export interface PreviewTab {
  id: string;
  worktree: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  active: boolean;
}

// A host, with an optional port, and nothing or a path after it: `localhost:3000/login`.
const BARE_HOST = /^[^\s/:?#@]+(:\d+)?([/?#]|$)/;

/** The URL a tab loads for what was typed: a bare host gets `http://`. Throws for anything but
 *  http, https and about:blank. */
export function normaliseUrl(input: string): string {
  const text = input.trim();
  if (text === "about:blank") return text;
  if (text === "") throw new Error("type a URL");
  let url: URL;
  try {
    url = new URL(BARE_HOST.test(text) ? `http://${text}` : text);
  } catch {
    throw new Error(`not a URL: ${text}`);
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.hostname === "") {
    throw new Error(`the preview opens only http and https URLs, not ${url.protocol}`);
  }
  return url.href;
}

function isAllowed(url: string): boolean {
  try {
    return normaliseUrl(url) !== "";
  } catch {
    return false;
  }
}

interface Tab {
  id: string;
  worktree: string;
  view: PreviewView;
}

export class PreviewManager {
  private tabs: Tab[] = [];
  private active: Tab | null = null;
  private shown: Tab | null = null;
  private area: Rect | null = null;
  private device: Size | null = null;
  private hidden = false;
  private next = 1;

  constructor(
    private readonly deps: PreviewDeps,
    private readonly home: string,
  ) {}

  /** The session of a worktree: `<home>/desktop/previews/<digest>`, the digest being the first
   *  16 hex characters of the SHA-256 of its path. In the home, as the layouts are, so a run with
   *  a temporary home leaves your real sessions alone. */
  sessionDir(worktree: string): string {
    const digest = createHash("sha256").update(worktree).digest("hex").slice(0, 16);
    return join(this.home, "desktop", "previews", digest);
  }

  list(): PreviewTab[] {
    return this.tabs.map(({ id, worktree, view }) => ({
      id,
      worktree,
      url: view.url,
      title: view.title,
      loading: view.loading,
      canGoBack: view.canGoBack(),
      canGoForward: view.canGoForward(),
      active: this.active?.id === id,
    }));
  }

  /** Opens a tab on the worktree's session, at `url` or a blank page, in front. */
  open(worktree: string, url?: string): string {
    if (!isAbsolute(worktree)) throw new Error("a preview needs the worktree's absolute path");
    const target = url === undefined ? "about:blank" : normaliseUrl(url);
    const id = `p${this.next++}`;
    const events: PreviewEvents = {
      changed: () => this.changed(),
      open: (url) => {
        if (isAllowed(url)) this.open(worktree, url);
      },
      allowed: isAllowed,
    };
    const tab: Tab = { id, worktree, view: this.deps.createView(this.sessionDir(worktree), events) };
    this.tabs.push(tab);
    this.active = tab;
    tab.view.load(target);
    this.render();
    return id;
  }

  navigate(id: string, url: string): void {
    this.tab(id).view.load(normaliseUrl(url));
  }

  back(id: string): void {
    this.tab(id).view.goBack();
  }

  forward(id: string): void {
    this.tab(id).view.goForward();
  }

  reload(id: string): void {
    this.tab(id).view.reload();
  }

  select(id: string): void {
    this.active = this.tab(id);
    this.render();
  }

  close(id: string): void {
    const tab = this.tab(id);
    const at = this.tabs.indexOf(tab);
    if (this.shown === tab) {
      this.deps.hide(tab.view);
      this.shown = null;
    }
    this.tabs.splice(at, 1);
    tab.view.close();
    if (this.active === tab) this.active = this.tabs[at] ?? this.tabs[at - 1] ?? null;
    this.render();
  }

  closeAll(): void {
    for (const tab of [...this.tabs]) this.close(tab.id);
  }

  /** Shows the active tab in `area`, the panel's viewport in window coordinates, at `device`'s
   *  size if one is given: centred across, at the top, and never larger than the area. */
  place(area: Rect, device: Size | null): void {
    this.area = area;
    this.device = device;
    this.hidden = false;
    this.render();
  }

  /** Takes the preview off the window until the next `place`: the panel is gone, or something
   *  of the page (a menu, a dialog) must show where the view would cover it. */
  hide(): void {
    this.hidden = true;
    this.render();
  }

  private tab(id: string): Tab {
    const tab = this.tabs.find((tab) => tab.id === id);
    if (tab === undefined) throw new Error(`no preview tab ${id}`);
    return tab;
  }

  private bounds(): Rect | null {
    if (this.area === null) return null;
    const { x, y, width, height } = this.area;
    const w = this.device ? Math.min(this.device.width, width) : width;
    const h = this.device ? Math.min(this.device.height, height) : height;
    return {
      x: Math.round(x + (width - w) / 2),
      y: Math.round(y),
      width: Math.round(w),
      height: Math.round(h),
    };
  }

  private render(): void {
    const bounds = this.bounds();
    const want = this.hidden || bounds === null ? null : this.active;
    if (this.shown !== null && this.shown !== want) this.deps.hide(this.shown.view);
    if (want !== null && bounds !== null) {
      want.view.setBounds(bounds);
      if (this.shown !== want) this.deps.show(want.view);
    }
    this.shown = want;
    this.changed();
  }

  private changed(): void {
    this.deps.changed(this.list());
  }
}
