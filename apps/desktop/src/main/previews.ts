// The browser preview: one view per tab, and one session per worktree, so two worktrees' apps
// never share cookies or storage. The tabs live here rather than in the renderer, which unmounts
// the Preview panel whenever another tab or view is in front. Electron is reached through
// `PreviewDeps` (the real ones are in system.ts), so the tests run without it.
//
// What a preview shows is the app under development, or whatever it links to: data, never
// trusted (spec principle 11). A tab loads only http, https and about:blank.
//
// Agents drive tabs through the browser tools (packages/browser-tools, ADR 0005), and see only
// the tabs they opened and those you shared with them: `agentHost` is their way in.
//
// You select an element of the tab in front to chat about it (`pick`, elementPick.ts).

import { createHash } from "node:crypto";
import { isAbsolute, join } from "node:path";

import {
  PageState,
  type Caller,
  type Cdp,
  type PageHost,
  type PageInfo,
} from "@openfleet/browser-tools";

import {
  inspect,
  located,
  readElement,
  saveSelection,
  visiblePart,
  type Inspection,
  type PickedElement,
} from "./elementPick";
import {
  TabLog,
  type ConsoleMessage,
  type PreviewLog,
  type RequestDetails,
  type RequestEnd,
} from "./previewLog";
import { fetchLimited, stackSource } from "./stackSource";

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
  /** The page logged to its console. */
  console(message: ConsoleMessage): void;
  /** One of the page's requests started, or ended. */
  requestStarted(details: RequestDetails): void;
  requestEnded(end: RequestEnd): void;
}

/** One tab's page: a `WebContentsView` in the app. */
export interface PreviewView {
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  load(url: string): void;
  /** Settles once the last `load` has finished or failed. */
  loaded(): Promise<void>;
  /** The page's DevTools protocol, attached on the first call; the same object until it is
   *  detached. */
  cdp(): Cdp;
  goBack(): void;
  goForward(): void;
  reload(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  setBounds(rect: Rect): void;
  /** A PNG of `rect` of what the page shows (viewport coordinates), or null when there is no
   *  image. */
  capture(rect: Rect): Promise<Uint8Array | null>;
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
  /** The tab's console or network log changed. */
  logged(id: string): void;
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
  /** The agent that opened it, or null for you. */
  owner: string | null;
  /** The agents you shared it with. */
  sharedWith: string[];
  /** You are selecting an element in it. */
  picking: boolean;
}

/** What a page showed, for the window to draw while something of its own covers the page. */
export interface Still {
  png: Uint8Array;
  /** Where the page was, in the area it is shown in. */
  at: Rect;
}

/** The page with its picked element, laid out again at another size. */
export interface Redrawn {
  /** Null when the page gave no image. */
  still: Still | null;
  /** Where the element is now in the page's viewport; null when the page no longer shows it. */
  box: Rect | null;
}

/** How long a page that is off the window has to take a new size, and how often to look. */
const RESIZE_TIMEOUT_MS = 1_000;
const RESIZE_POLL_MS = 25;

/** `open`'s options: an agent opens its tabs as their owner, in the background. */
export interface OpenOptions {
  owner?: string;
  /** Leave the active tab in front. */
  background?: boolean;
}

/** The size an agent's tab renders at until it is shown: one that is never on the window
 *  still lays out and paints, so it can be read and screenshotted. */
export const BACKGROUND_SIZE: Size = { width: 1280, height: 800 };

/** How long an agent's open or navigate waits for the page to load. */
const LOAD_TIMEOUT_MS = 30_000;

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

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A page of this machine's, for your browser: a chat's server opened from its Terminal tab.
 *  Throws for any other URL, so the window can't send the browser anywhere else. */
export function localPage(url: unknown): string {
  const page = typeof url === "string" ? normaliseUrl(url) : "";
  const { protocol, hostname } = new URL(page === "" || page === "about:blank" ? "x:" : page);
  if ((protocol !== "http:" && protocol !== "https:") || !LOCAL_HOSTS.has(hostname)) {
    throw new Error(`opens only this machine's pages in the browser, not ${String(url)}`);
  }
  return page;
}

function isAllowed(url: string): boolean {
  try {
    return normaliseUrl(url) !== "";
  } catch {
    return false;
  }
}

/** Tab ids `p1`, `p2`… for a manager on its own. */
function counter(): () => string {
  let next = 1;
  return () => `p${next++}`;
}

interface Tab {
  id: string;
  worktree: string;
  view: PreviewView;
  owner: string | null;
  sharedWith: Set<string>;
  state: PageState | null;
  log: TabLog;
  /** The backend node id of the element last picked in it. */
  picked: number | null;
}

/** Waits until the page has this size. One that never says so is taken as it is. */
async function resized(cdp: Cdp, { width, height }: Size): Promise<void> {
  const expression = `innerWidth === ${width} && innerHeight === ${height}`;
  const deadline = Date.now() + RESIZE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const answer = (await cdp
      .send("Runtime.evaluate", { expression, returnByValue: true })
      .catch(() => null)) as { result?: { value?: unknown } } | null;
    if (answer?.result?.value === true) return;
    await new Promise((done) => setTimeout(done, RESIZE_POLL_MS));
  }
}

export class PreviewManager {
  private tabs: Tab[] = [];
  private active: Tab | null = null;
  private shown: Tab | null = null;
  private area: Rect | null = null;
  private device: Size | null = null;
  private hidden = false;
  private picking: { tab: Tab; inspection: Inspection } | null = null;

  constructor(
    private readonly deps: PreviewDeps,
    private readonly home: string,
    /** How a selected element's module and source map are read from the page's dev server. */
    private readonly fetchText: (url: string) => Promise<string> = fetchLimited,
    /** A new tab's id: unique across the app's managers (previewHub.ts). */
    private readonly nextId: () => string = counter(),
  ) {}

  /** The session of a worktree: `<home>/desktop/previews/<digest>`, the digest being the first
   *  16 hex characters of the SHA-256 of its path. In the home, as the layouts are, so a run with
   *  a temporary home leaves your real sessions alone. */
  sessionDir(worktree: string): string {
    const digest = createHash("sha256").update(worktree).digest("hex").slice(0, 16);
    return join(this.home, "desktop", "previews", digest);
  }

  list(): PreviewTab[] {
    return this.tabs.map(({ id, worktree, view, owner, sharedWith }) => ({
      id,
      worktree,
      url: view.url,
      title: view.title,
      loading: view.loading,
      canGoBack: view.canGoBack(),
      canGoForward: view.canGoForward(),
      active: this.active?.id === id,
      owner,
      sharedWith: [...sharedWith],
      picking: this.picking?.tab.id === id,
    }));
  }

  /** Opens a tab on the worktree's session, at `url` or a blank page, in front unless
   *  `background`. A tab an agent opens is its own (`owner`). */
  open(worktree: string, url?: string, options: OpenOptions = {}): string {
    if (!isAbsolute(worktree)) throw new Error("a preview needs the worktree's absolute path");
    const target = url === undefined ? "about:blank" : normaliseUrl(url);
    const id = this.nextId();
    const { owner, background = false } = options;
    const log = new TabLog();
    // What a page reports after its tab closed is dropped.
    const record = (write: () => void) => {
      if (!this.tabs.some((tab) => tab.id === id)) return;
      write();
      this.deps.logged(id);
    };
    const events: PreviewEvents = {
      changed: () => this.changed(),
      // A window the page opens belongs to whoever owns the page; an agent's stays in the
      // background, as the page that opened it did.
      open: (url) => {
        if (isAllowed(url)) this.open(worktree, url, { owner, background: owner !== undefined });
      },
      allowed: isAllowed,
      console: (message) => record(() => log.console(message)),
      requestStarted: (details) => record(() => log.requestStarted(details)),
      requestEnded: (end) => record(() => log.requestEnded(end)),
    };
    const tab: Tab = {
      id,
      worktree,
      view: this.deps.createView(this.sessionDir(worktree), events),
      owner: owner ?? null,
      sharedWith: new Set(),
      state: null,
      picked: null,
      log,
    };
    // An agent's tab is attached before it loads, so its console has the page's first
    // messages; `agentHost().open` waits for this and reports a failure.
    if (owner !== undefined) {
      try {
        this.pageState(tab)
          .enable()
          .catch(() => {});
      } catch (error) {
        tab.view.close();
        throw error;
      }
    }
    this.tabs.push(tab);
    if (background) tab.view.setBounds({ x: 0, y: 0, ...BACKGROUND_SIZE });
    if (!background || this.active === null) {
      if (this.active !== null) this.stopPicking(this.active);
      this.active = tab;
    }
    tab.view.load(target);
    this.render();
    return id;
  }

  /** What the tab's page has logged and fetched, the newest up to a limit. */
  log(id: string): PreviewLog {
    return this.tab(id).log.snapshot();
  }

  clearLog(id: string): void {
    this.tab(id).log.clear();
    this.deps.logged(id);
  }

  /** Lets `agent` use the tab through the browser tools. */
  share(id: string, agent: string): void {
    if (agent === "") throw new Error("share a tab with an agent");
    this.tab(id).sharedWith.add(agent);
    this.changed();
  }

  unshare(id: string, agent: string): void {
    this.tab(id).sharedWith.delete(agent);
    this.changed();
  }

  /** The browser tools' way to the tabs: an agent sees the tabs it opened and those shared
   *  with it, and opens tabs of its own, in its worktree's session, in the background. */
  agentHost(): PageHost {
    const sees = (caller: Caller, tab: Tab) =>
      tab.owner === caller.agent || tab.sharedWith.has(caller.agent);
    const visible = (caller: Caller, id: string): Tab => {
      const tab = this.tabs.find((tab) => tab.id === id);
      // The same words whether or not the tab exists: an agent learns nothing of yours.
      if (tab === undefined || !sees(caller, tab)) {
        throw new Error(`page ${id} is not shared with you`);
      }
      return tab;
    };
    const info = (tab: Tab): PageInfo => ({
      id: tab.id,
      url: tab.view.url,
      title: tab.view.title,
      owner: tab.owner,
    });
    const settle = async (view: PreviewView) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise((done) => (timer = setTimeout(done, LOAD_TIMEOUT_MS)));
      try {
        await Promise.race([view.loaded(), timeout]);
      } finally {
        clearTimeout(timer);
      }
    };
    return {
      list: (caller) => this.tabs.filter((tab) => sees(caller, tab)).map(info),
      open: async (caller, url) => {
        const id = this.open(caller.worktree, url, { owner: caller.agent, background: true });
        const tab = visible(caller, id);
        try {
          await this.pageState(tab).enable();
        } catch (error) {
          // A tab the agent can't drive isn't left behind where nobody would see it.
          this.close(id);
          throw error;
        }
        await settle(tab.view);
        return id;
      },
      navigate: async (caller, id, url) => {
        const tab = visible(caller, id);
        tab.view.load(normaliseUrl(url));
        await settle(tab.view);
      },
      page: (caller, id) => {
        const tab = visible(caller, id);
        return { info: info(tab), state: this.pageState(tab) };
      },
    };
  }

  /** The tab's page state, on its current CDP: a new one after the debugger was detached. */
  private pageState(tab: Tab): PageState {
    const cdp = tab.view.cdp();
    if (tab.state === null || tab.state.cdp !== cdp) tab.state = new PageState(cdp);
    return tab.state;
  }

  /** Lets you point at an element of the tab, which must be the one in front, and describes the
   *  one you click, with a screenshot of it kept under the home; null when you stop first. A
   *  new pick, a navigation, another tab in front or the tab's close stops it. */
  async pick(id: string): Promise<PickedElement | null> {
    const tab = this.tab(id);
    if (tab !== this.active) throw new Error("select an element in the tab in front");
    this.cancelPick();
    const inspection = inspect(tab.view.cdp());
    this.picking = { tab, inspection };
    this.changed();
    let node: number | null;
    try {
      node = await inspection.picked;
    } finally {
      if (this.picking?.inspection === inspection) {
        this.picking = null;
        this.changed();
      }
    }
    if (node === null) return null;
    tab.picked = node;
    // Read and captured on the page it was clicked on, or not at all.
    const url = tab.view.url;
    const { element, viewport, stack } = await readElement(tab.view.cdp(), node, tab.worktree);
    if (element.source === null) {
      // React 19: where its JSX ran, mapped back through the dev server's source map.
      const found = await stackSource(stack, url, this.fetchText);
      if (found !== null) element.source = located(found.file, found.line, found.column, tab.worktree);
    }
    const part = visiblePart(element.box, viewport);
    const png = part === null ? null : await tab.view.capture(part).catch(() => null);
    if (tab.view.url !== url || !this.tabs.includes(tab)) {
      throw new Error("the page changed before the element was read; select it again");
    }
    return {
      ...element,
      url,
      screenshot: png === null ? null : saveSelection(this.home, png),
    };
  }

  /** What the tab in front shows now; null when it is not on the window or gives no image. */
  async still(id: string): Promise<Still | null> {
    const tab = this.tab(id);
    const at = this.bounds();
    if (this.shown !== tab || at === null || this.area === null) return null;
    return this.capture(tab, this.area, at);
  }

  /** Lays the tab in front out for `area` and `device` as `place` would, but leaves it off the
   *  window if it is, and gives a still of it with the picked element's new place, scrolled into
   *  view. Null when it was placed again, or another tab came in front, before it was done. */
  async redraw(id: string, area: Rect, device: Size | null): Promise<Redrawn | null> {
    const tab = this.tab(id);
    if (tab !== this.active) return null;
    this.area = area;
    this.device = device;
    const at = this.bounds()!;
    tab.view.setBounds(at);
    await resized(tab.view.cdp(), at);
    const box = tab.picked === null ? null : await this.boxOf(tab, tab.picked);
    const still = await this.capture(tab, area, at);
    return this.area === area && this.active === tab ? { still, box } : null;
  }

  private async capture(tab: Tab, area: Rect, at: Rect): Promise<Still | null> {
    const { width, height } = at;
    const png = await tab.view.capture({ x: 0, y: 0, width, height }).catch(() => null);
    if (png === null) return null;
    return {
      png,
      at: { x: at.x - Math.round(area.x), y: at.y - Math.round(area.y), width, height },
    };
  }

  /** Where the element is once scrolled into view; null when it is gone or not displayed. */
  private async boxOf(tab: Tab, node: number): Promise<Rect | null> {
    try {
      const cdp = tab.view.cdp();
      await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node });
      const { box } = (await readElement(cdp, node, tab.worktree)).element;
      return box.width > 0 && box.height > 0 ? box : null;
    } catch {
      return null;
    }
  }

  /** Stops pointing, if you are. */
  cancelPick(): void {
    this.picking?.inspection.cancel();
  }

  /** Stops pointing in `tab`: it navigates, closes or goes behind another. */
  private stopPicking(tab: Tab): void {
    if (this.picking?.tab === tab) this.cancelPick();
  }

  navigate(id: string, url: string): void {
    const tab = this.tab(id);
    this.stopPicking(tab);
    tab.view.load(normaliseUrl(url));
  }

  back(id: string): void {
    const tab = this.tab(id);
    this.stopPicking(tab);
    tab.view.goBack();
  }

  forward(id: string): void {
    const tab = this.tab(id);
    this.stopPicking(tab);
    tab.view.goForward();
  }

  reload(id: string): void {
    const tab = this.tab(id);
    this.stopPicking(tab);
    tab.view.reload();
  }

  select(id: string): void {
    const tab = this.tab(id);
    if (this.active !== null && this.active !== tab) this.stopPicking(this.active);
    this.active = tab;
    this.render();
  }

  close(id: string): void {
    const tab = this.tab(id);
    this.stopPicking(tab);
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
