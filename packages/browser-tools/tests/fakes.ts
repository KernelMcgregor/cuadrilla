// A CDP that records what it is sent and answers from a table, and a page host with two agents'
// pages and one of yours, so the tools and the server run without a browser.

import type { Caller } from "../src/auth";
import { PageState, type Cdp } from "../src/cdp";
import type { PageHost, PageInfo } from "../src/tools";

type Json = Record<string, unknown>;

export class FakeCdp implements Cdp {
  sent: { method: string; params?: Json }[] = [];
  answers: Record<string, unknown> = {};
  private listeners: ((method: string, params: Json) => void)[] = [];

  async send(method: string, params?: Json): Promise<unknown> {
    this.sent.push({ method, params });
    const answer = this.answers[method];
    if (answer instanceof Error) throw answer;
    return typeof answer === "function" ? answer(params) : (answer ?? {});
  }

  on(listener: (method: string, params: Json) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((other) => other !== listener);
    };
  }

  emit(method: string, params: Json): void {
    for (const listener of this.listeners) listener(method, params);
  }

  methods(): string[] {
    return this.sent.map(({ method }) => method);
  }
}

export const ALICE: Caller = { agent: "fix-login-3f2a", worktree: "/tmp/my-app" };
export const BOB: Caller = { agent: "add-search-9c1d", worktree: "/tmp/my-app-search" };

interface Page {
  info: PageInfo;
  state: PageState;
  cdp: FakeCdp;
  sharedWith: Set<string>;
}

export class FakeHost implements PageHost {
  pages: Page[] = [];
  opened: { caller: Caller; url: string }[] = [];
  private next = 1;

  add(owner: string | null, url: string, sharedWith: string[] = []): Page {
    const cdp = new FakeCdp();
    const page: Page = {
      info: { id: `p${this.next++}`, url, title: "my-app", owner },
      state: new PageState(cdp),
      cdp,
      sharedWith: new Set(sharedWith),
    };
    this.pages.push(page);
    return page;
  }

  private visible(caller: Caller): Page[] {
    return this.pages.filter(
      (page) => page.info.owner === caller.agent || page.sharedWith.has(caller.agent),
    );
  }

  list(caller: Caller): PageInfo[] {
    return this.visible(caller).map((page) => page.info);
  }

  async open(caller: Caller, url: string): Promise<string> {
    if (!url.startsWith("http")) throw new Error("the preview opens only http and https URLs");
    this.opened.push({ caller, url });
    const page = this.add(caller.agent, url);
    await page.state.enable();
    return page.info.id;
  }

  async navigate(caller: Caller, id: string, url: string): Promise<void> {
    this.page(caller, id).info.url = url;
  }

  page(caller: Caller, id: string): { info: PageInfo; state: PageState } {
    const page = this.visible(caller).find((page) => page.info.id === id);
    if (page === undefined) throw new Error(`page ${id} is not shared with you`);
    return page;
  }
}
