// The Preview of a chat that is ready to test (#678, ADR 0026): agentd says which chats are, and
// whether the profile has the Preview start by itself (core/ready.py). This runs the project's
// confirmed run commands in the chat's worktree, once per change, then opens the page they serve
// in a tab of the chat's or, when it has one, loads it again.
//
// A change that got ready while the app runs starts at once. One from before starts when you open
// its chat (`start`): a launch would otherwise start every chat's servers together.

import type { PreviewManager } from "./previews";
import { findAgent } from "./terminals";

/** An entry of the live state's `ready` (`ready_to_test` in agentd's core/ready.py). */
export interface ReadyChat {
  chat: string;
  /** Whose worktree its run commands and its pages are in. */
  agent: string;
  /** Its checks, and when they ended: both together are one change to try. */
  round: number;
  since: string | null;
  /** The Preview starts by itself. */
  preview: boolean;
}

export interface ReadyDeps {
  /** The last live state. */
  state(): unknown;
  /** Runs the project's confirmed run commands for the agent; those that run are left alone. */
  run(agentId: string): Promise<void>;
  /** The previews of the agent's folder; null while no window shows it. */
  previews(agentId: string): PreviewManager | null;
  /** Whether a page answers there. */
  isPage(url: string): Promise<boolean>;
  wait(ms: number): Promise<void>;
  /** When the app started, in milliseconds. */
  startedAt: number;
}

/** How long a page is waited for once the commands were started, and how often it is looked for. */
export const PAGE_WAIT_MS = 120_000;
export const PAGE_POLL_MS = 1000;
const PAGE_TIMEOUT_MS = 2000;

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

function entriesOf<T>(state: unknown, key: string): T[] {
  const found = (state as Record<string, unknown> | null)?.[key];
  return Array.isArray(found) ? (found as T[]) : [];
}

const keyOf = ({ chat, round, since }: ReadyChat) => `${chat} ${round} ${since}`;

/** The port of a page of this machine's; null for any other. */
function localPort(url: string): number | null {
  try {
    const { hostname, port, protocol } = new URL(url);
    return LOCAL.has(hostname) ? Number(port || (protocol === "https:" ? 443 : 80)) : null;
  } catch {
    return null;
  }
}

/** Whether the server at `url` gives a page, rather than an API's answer or an error. */
export async function servesPage(url: string): Promise<boolean> {
  try {
    const reply = await fetch(url, {
      headers: { accept: "text/html" },
      redirect: "manual",
      signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    });
    void reply.body?.cancel().catch(() => {});
    if (reply.status >= 300 && reply.status < 400) return true;
    return reply.ok && (reply.headers.get("content-type") ?? "").includes("text/html");
  } catch {
    return false;
  }
}

export class ReadyPreviews {
  /** The changes whose commands were run, with how that went; a failed one may be tried again. */
  private readonly runs = new Map<string, Promise<void>>();
  /** Those started without being asked. */
  private readonly seen = new Set<string>();
  /** The last look for each chat's page: one before it is given up. */
  private readonly looks = new Map<string, symbol>();

  constructor(private readonly deps: ReadyDeps) {}

  /** The live state changed: starts what got ready since the app did. */
  update(): void {
    for (const entry of this.ready()) {
      // agentd's times are in whole seconds.
      const fresh = Date.parse(entry.since ?? "") >= Math.floor(this.deps.startedAt / 1000) * 1000;
      if (!entry.preview || !fresh || this.seen.has(keyOf(entry))) continue;
      if (this.deps.previews(entry.agent) === null) continue;
      this.seen.add(keyOf(entry));
      // Why it failed is said where the chat is open, which starts it again.
      this.begin(entry).catch(() => {});
    }
  }

  /** You opened the chat: starts its Preview, unless this change's was. Throws why its commands
   *  could not be run. */
  async start(chatId: string): Promise<void> {
    const entry = this.ready().find(({ chat }) => chat === chatId);
    if (entry?.preview) await this.begin(entry);
  }

  private ready(): ReadyChat[] {
    return entriesOf<ReadyChat>(this.deps.state(), "ready");
  }

  private begin(entry: ReadyChat): Promise<void> {
    const key = keyOf(entry);
    const known = this.runs.get(key);
    if (known !== undefined) return known;
    const run = this.deps.run(entry.agent);
    this.runs.set(key, run);
    run
      .catch(() => void this.runs.delete(key))
      // Also when none could be run: an agent may have started a server.
      .then(() => this.show(entry))
      .catch((error) => console.error("ready to test:", error));
    return run;
  }

  /** Loads the chat's page again, or opens the first one that a server of the chat gives. */
  private async show(entry: ReadyChat): Promise<void> {
    const key = keyOf(entry);
    const look = Symbol(key);
    this.looks.set(entry.chat, look);
    for (let waited = 0; waited <= PAGE_WAIT_MS; waited += PAGE_POLL_MS) {
      const state = this.deps.state();
      if (!this.ready().some((each) => keyOf(each) === key)) return; // the chat went on
      const previews = this.deps.previews(entry.agent);
      const worktree = findAgent(state, entry.agent)?.cwd ?? null;
      if (previews === null || worktree === null) return;
      const servers = entriesOf<{ chat: string; port: number; url: string; run?: string | null }>(
        state,
        "servers",
      ).filter(({ chat }) => chat === entry.chat);
      // Yours only: an agent's page is in the middle of what it does.
      const open = previews
        .list()
        .filter((tab) => tab.worktree === worktree && tab.owner === null)
        .filter((tab) => servers.some(({ port }) => port === localPort(tab.url)));
      if (open.length > 0) {
        const answers = await this.deps.isPage(open[0].url);
        if (this.looks.get(entry.chat) !== look) return;
        if (answers) {
          const left = new Set(previews.list().map(({ id }) => id));
          for (const { id } of open) if (left.has(id)) previews.reload(id);
          return;
        }
      } else {
        // Those of the run commands first.
        for (const { url } of [...servers].sort((a, b) => Number(!a.run) - Number(!b.run))) {
          const answers = await this.deps.isPage(url);
          if (this.looks.get(entry.chat) !== look) return;
          if (!answers) continue;
          previews.open(worktree, url, { background: true });
          return;
        }
      }
      await this.deps.wait(PAGE_POLL_MS);
      if (this.looks.get(entry.chat) !== look) return;
    }
  }
}
