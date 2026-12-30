// @vitest-environment jsdom
// Source control by task (docs/design/44): your checkout, then each chat's worktree.

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FileDiff } from "../src/main/fileDiff";
import type { Change, SourceState, SyncAction, SyncResult } from "../src/main/source";
import type { TaskWork, WorkRepo } from "../src/main/tasks";
import type { TabId } from "../src/renderer/layout/model";
import { DraftsContext } from "../src/renderer/layout/drafts";
import { RevealContext } from "../src/renderer/layout/reveal";
import { onSelectAgent } from "../src/renderer/session/selection";
import { SourcePanel } from "../src/renderer/source/SourcePanel";
import type { AgentStatus, LiveState } from "../src/renderer/tasks/state";
import { noGit } from "./fixtures/git";
import { graph } from "./fixtures/graph";
import { agent, live } from "./fixtures/live";

vi.mock("../src/renderer/source/monaco", () => ({
  createDiff: (_host: HTMLElement, _options: unknown, onCounts: (counts: object) => void) => ({
    show: () => (onCounts({ added: 34, removed: 2 }), []),
    split: () => {},
    dark: () => {},
    dispose: () => {},
  }),
}));

const changed = (path: string, kind: "modified" | "untracked" = "modified"): Change => ({
  path,
  from: null,
  staged: null,
  unstaged: kind,
});
const source = (...changes: Change[]): SourceState => ({
  branch: "main",
  head: "0123456",
  upstream: "origin/main",
  remotes: ["origin"],
  ahead: 0,
  behind: 0,
  changes,
  toPush: [],
  toPull: [],
  stashes: [],
});
const commit = (hash: string, message: string) => ({
  hash: hash.padEnd(40, "0"),
  message,
  author: "Dev",
  committerDate: "2026-12-29T13:12:00Z",
});
const work = (repo: string | null, more: Partial<WorkRepo> = {}): WorkRepo => ({
  repo,
  branch: "orch/invoice-export",
  base: "main",
  changes: [],
  commits: [],
  ahead: 0,
  ...more,
});
const ok = () => vi.fn(async (): Promise<SyncResult> => ({ ok: true }));

let state: LiveState;
let tasks: TaskWork[];
let sources: Record<string, SourceState>;
let replies: Record<string, unknown>;
let drafts: Map<string, unknown>;
const reveal = vi.fn<(id: TabId) => void>();
const call = vi.fn(async (_method: string, path: string, _body?: unknown): Promise<unknown> => {
  const key = Object.keys(replies).find((end) => path.endsWith(end));
  return key === undefined ? {} : replies[key];
});

const lead = (id: string, title: string, status: AgentStatus = "done") =>
  agent(id, { role: "lead", title, branch: "", status });
const row = (id: string, title: string, chatState: string) => ({
  id,
  title,
  state: chatState,
  lead: { status: "done" },
  agents: 1,
});

/** Two repositories, two chats: one with work in both, one that has only commits. */
beforeEach(() => {
  reveal.mockReset();
  call.mockClear();
  drafts = new Map();
  state = live([lead("invoice", "Invoice export to CSV"), lead("audit", "Audit log for admins")]);
  Object.assign(state.projects[0], {
    git: false,
    base_branch: "",
    repos: ["backend", "frontend"].map((name) => ({ name, path: `~/src/my-app/${name}`, branch: "main" })),
  });
  sources = {
    backend: source(changed("app/settings.py"), changed("docs/invoices.md", "untracked")),
    frontend: source(),
  };
  tasks = [
    { chat: "audit", repos: [work("backend", { branch: "orch/audit-log", commits: [commit("aa", "Log it")], ahead: 5 })] },
    {
      chat: "invoice",
      repos: [
        work("backend", {
          changes: [changed("app/routers/invoices.py")],
          commits: [commit("4e1c9a0", "Add GET /invoices/export.csv")],
          ahead: 1,
        }),
        work("frontend", { commits: [commit("9d03e2f", "Add the Export CSV button")], ahead: 1 }),
      ],
    },
  ];
  replies = {
    "/chats": {
      chats: [row("invoice", "Invoice export to CSV", "in_review"), row("audit", "Audit log for admins", "done")],
    },
    "/applied": { files: [{ path: "backend/docs/invoices.md", chat_id: "invoice" }] },
    "/chats/invoice/team": {
      agents: [
        { agent_id: "invoice", name: "lead", role: "lead", parent_id: null, commits: [], files: [] },
        {
          agent_id: "csv",
          name: "CSV export route",
          role: "worker",
          parent_id: "invoice",
          commits: [{ sha: "4e1c9a0".padEnd(40, "0"), repo: "backend" }],
          files: [{ path: "backend/app/routers/invoices.py" }],
        },
      ],
    },
  };
  window.openfleet = {
    service: {
      status: async () => ({ state: "running", port: 8790, version: "0.4.0", owned: true, pid: 42, error: null }),
      onStatus: () => () => {},
    },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    agentd: { call, current: async () => state, watchEvents: () => () => {}, watchChat: () => () => {}, onState: () => () => {} },
    git: {
      ...noGit(),
      repos: async () =>
        Object.entries(sources).map(([name, each]) => ({
          name, branch: "main", head: "0123456", ahead: each.ahead, behind: each.behind, changes: each.changes.length,
        })),
      graph: async () => graph(),
      source: async (repo?: string) => sources[repo ?? ""] ?? null,
      tasks: async () => tasks,
      diff: async (): Promise<FileDiff> => ({ kind: "text", before: "1", after: "2" }),
      pulls: async () => ({ ok: true, host: "github.com", pulls: [] }),
    },
  } as unknown as typeof window.openfleet;
});
afterEach(cleanup);

const show = () =>
  render(
    <DraftsContext.Provider value={drafts}>
      <RevealContext.Provider value={reveal}>
        <SourcePanel onStartChat={() => {}} />
      </RevealContext.Provider>
    </DraftsContext.Provider>,
  );
const section = (name: string) => screen.findByRole("region", { name });
const head = async (name: string) =>
  within(await section(name)).getByRole("button", { name: new RegExp(`^${name}`) });
async function open(name: string) {
  await userEvent.click(await head(name));
  return section(name);
}
const INVOICE = "Invoice export to CSV";

describe("Source control by task", () => {
  it("has a chat's changes under the chat, and not under your checkout", async () => {
    show();
    const yours = await section("Your checkout");
    expect(await within(yours).findByText("settings.py")).toBeTruthy();
    expect(within(yours).queryByText("invoices.py")).toBeNull();
    await waitFor(async () => expect((await head("Your checkout")).textContent).toContain("2 changes"));
    expect((await head("Your checkout")).textContent).toContain("backend main · frontend main");

    // A chat's is folded until you open it.
    expect((await head(INVOICE)).getAttribute("aria-expanded")).toBe("false");
    expect((await head(INVOICE)).textContent).toMatch(/invoice-export · in review.*1 change · 2 commits/);
    const chat = await open(INVOICE);
    const backend = within(chat).getByRole("group", { name: "backend" });
    expect(within(backend).getByText("invoices.py")).toBeTruthy();
    expect(within(backend).getByText("1 commit not landed")).toBeTruthy();
    expect(within(backend).getByText("Add GET /invoices/export.csv")).toBeTruthy();
    const frontend = within(chat).getByRole("group", { name: "frontend" });
    expect(within(frontend).getByText("Add the Export CSV button")).toBeTruthy();
    expect(within(chat).queryByText("settings.py")).toBeNull();
    // Who made the commit, as the chat's record knows.
    expect(await within(backend).findByRole("img", { name: "CSV export route" })).toBeTruthy();
    expect(within(frontend).queryByRole("img", { name: /route/ })).toBeNull();
  });

  it("lists the chats as the chat list does, with how many commits there are beyond those shown", async () => {
    show();
    await section(INVOICE);
    await waitFor(() => {
      const names = screen.getAllByRole("region").map((each) => each.getAttribute("aria-label"));
      const of = names.filter((name) => ["Your checkout", INVOICE, "Audit log for admins"].includes(name!));
      expect(of).toEqual(["Your checkout", INVOICE, "Audit log for admins"]);
    });
    const audit = await open("Audit log for admins");
    expect((await head("Audit log for admins")).textContent).toContain("5 commits");
    expect(within(audit).getByText("4 earlier")).toBeTruthy();
  });

  it("says which chat a file you applied came from", async () => {
    show();
    const yours = await section("Your checkout");
    const from = await within(yours).findByText(`from ${INVOICE}`);
    expect(from.closest("li")?.textContent).toContain("invoices.md");
    expect(within(yours).getAllByText(/^from /)).toHaveLength(1);
  });

  it("shows all, your checkout, or one chat, and keeps what you chose and folded", async () => {
    const { unmount } = show();
    await section(INVOICE);
    let shown = "All tasks";
    const pick = async (name: string) => {
      await userEvent.click(screen.getByRole("button", { name: shown }));
      shown = name;
      await userEvent.click(await screen.findByRole("menuitemcheckbox", { name }));
    };
    await pick("Your checkout");
    expect(screen.queryByRole("region", { name: INVOICE })).toBeNull();
    await pick(INVOICE);
    expect(screen.queryByRole("region", { name: "Your checkout" })).toBeNull();
    // The only one shown is open.
    expect(within(await section(INVOICE)).getByText("invoices.py")).toBeTruthy();
    await pick("All tasks");
    await userEvent.click(await head("Your checkout"));
    unmount();
    show();
    expect((await head("Your checkout")).getAttribute("aria-expanded")).toBe("false");
  });

  it("goes back to all once the chat it shows has no worktree any more", async () => {
    drafts.set("source:shown", "gone");
    show();
    expect(await section("Your checkout")).toBeTruthy();
    expect(await section(INVOICE)).toBeTruthy();
  });

  it("stages, commits and discards in the chat's worktree, by its id", async () => {
    const calls = { stage: ok(), commit: ok(), discard: ok() };
    Object.assign(window.openfleet.git, calls);
    tasks[1].repos[0].changes.push({ path: "app/csv.py", from: null, staged: "added", unstaged: null });
    state.projects[0].agents[0].status = "running";
    show();
    const chat = await open(INVOICE);
    await userEvent.click(within(chat).getByRole("button", { name: "Stage app/routers/invoices.py" }));
    expect(calls.stage).toHaveBeenCalledWith(["app/routers/invoices.py"], "backend", "invoice");

    await userEvent.type(within(chat).getByRole("textbox", { name: "Commit message" }), "Mine{Control>}{Enter}{/Control}");
    expect(calls.commit).toHaveBeenCalledWith("Mine", "backend", "invoice");

    await userEvent.click(within(chat).getByRole("button", { name: "Discard changes to app/routers/invoices.py" }));
    const ask = screen.getByRole("dialog", { name: "Discard changes to invoices.py?" });
    expect(ask.textContent).toContain("An agent of this chat is working there now.");
    await userEvent.click(within(ask).getByRole("button", { name: "Discard" }));
    expect(calls.discard).toHaveBeenCalledWith("app/routers/invoices.py", "backend", "invoice");
    // A chat's worktree has no stash button: stashes are the repository's, for all its worktrees.
    expect(within(chat).queryByRole("button", { name: "Stash all changes" })).toBeNull();
  });

  it("shows why an action failed in the section it was in", async () => {
    Object.assign(window.openfleet.git, {
      stage: vi.fn(async (): Promise<SyncResult> => ({ ok: false, error: "index.lock exists" })),
    });
    show();
    const chat = await open(INVOICE);
    await userEvent.click(within(chat).getByRole("button", { name: "Stage app/routers/invoices.py" }));
    expect((await within(chat).findByRole("alert")).textContent).toBe("index.lock exists");
    expect(within(await section("Your checkout")).queryByRole("alert")).toBeNull();
  });

  it("opens a chat's file with whose it is, and goes from there to the chat and its worktree", async () => {
    const diff = vi.fn(async (): Promise<FileDiff> => ({ kind: "text", before: "1", after: "2" }));
    const showWorktree = ok();
    Object.assign(window.openfleet.git, { diff, showWorktree });
    const picked = vi.fn();
    const stop = onSelectAgent(picked);
    show();
    const chat = await open(INVOICE);
    await userEvent.click(within(chat).getByRole("button", { name: /^invoices\.py/ }));
    const pane = await screen.findByRole("region", { name: "Diff of app/routers/invoices.py" });
    expect(diff).toHaveBeenCalledWith("app/routers/invoices.py", "unstaged", "backend", "invoice");
    expect(within(pane).getByText(INVOICE)).toBeTruthy();
    expect((await within(pane).findByText("CSV export route")).closest("p")?.textContent).toMatch(
      /^C?Changed by CSV export route · worktree invoice-export$/,
    );
    await userEvent.click(within(pane).getByRole("button", { name: "Show worktree" }));
    expect(showWorktree).toHaveBeenCalledWith("orch/invoice-export", "backend");
    await userEvent.click(within(pane).getByRole("button", { name: "Open the chat" }));
    expect(picked).toHaveBeenCalledWith("invoice");
    expect(reveal).toHaveBeenLastCalledWith("chat");
    stop();
  });

  it("opens the chat's Changes tab from its menu", async () => {
    show();
    const chat = await section(INVOICE);
    await userEvent.click(within(chat).getByRole("button", { name: `Actions for ${INVOICE}` }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Open its Changes" }));
    expect(reveal).toHaveBeenLastCalledWith("changes");
  });

  it("shows the chat's worktree on the disk from its menu, or why it can't, and its pull request's number", async () => {
    Object.assign(window.openfleet.git, {
      showWorktree: vi.fn(async (): Promise<SyncResult> => ({ ok: false, error: "It has no worktree now." })),
      pulls: async (_project: string, repo?: string) => ({
        ok: true,
        host: "github.com",
        pulls: repo === "backend" ? [{ branch: "orch/invoice-export", number: 7, title: "Export", url: "", draft: false, checks: "passed", unresolved: 0, review: null }] : [],
      }),
    });
    show();
    await waitFor(async () => expect((await head(INVOICE)).textContent).toContain("in review · PR #7"));
    const chat = await open(INVOICE);
    await userEvent.click(within(chat).getByRole("button", { name: `Actions for ${INVOICE}` }));
    await userEvent.click(screen.getByRole("menuitem", { name: /^Show worktree.*: frontend$/ }));
    expect((await within(chat).findByRole("alert")).textContent).toBe("It has no worktree now.");
  });

  it("lands a chat's commits, or shows its pull request", async () => {
    const pull = { number: 7, url: "", state: "open", draft: false };
    const repo = {
      name: "backend", branch: "orch/invoice-export", base: "main", branches: ["main"], files: 1, added: 34,
      removed: 2, commits: 1, uncommitted: 0, pull_request: pull, blocked: null, head: "a".repeat(40),
      tip: "b".repeat(40), remote: "origin", host: "GitHub", pushes: true, unpushed: 0, moved: false,
      merge: null, push: null,
    };
    replies["/chats/invoice/land"] = {
      ...{ title: "Invoice export", body: "", repos: [repo], how: "pull_request", chosen: null },
      ...{ stack: [{ branch: "main", chat: null }], chats: [] },
    };
    show();
    expect(within(await section(INVOICE)).queryByRole("button", { name: `Land ${INVOICE}` })).toBeNull();
    const chat = await open(INVOICE);
    await userEvent.click(within(chat).getByRole("button", { name: `Land ${INVOICE}` }));
    await userEvent.click(await screen.findByRole("button", { name: "Show pull request" }));
    expect(reveal).toHaveBeenLastCalledWith("pr");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says so when a worktree can't be read, or its commits can't be counted", async () => {
    tasks = [
      { chat: "invoice", repos: [work("backend", { ahead: null, unreadable: true })] },
      { chat: "audit", repos: [work("backend", { ahead: null, changes: [changed("a.py")] })] },
    ];
    show();
    expect(within(await open(INVOICE)).getByRole("alert").textContent).toContain("Git can't read it");
    const audit = await open("Audit log for admins");
    expect(within(audit).getByText(/^Its base, main, is gone/)).toBeTruthy();
  });
});

describe("Fetch, Pull and Push of your checkout", () => {
  let sync: ReturnType<typeof vi.fn<(action: SyncAction, repo?: string) => Promise<SyncResult>>>;
  beforeEach(() => {
    sync = vi.fn(async (action, repo) =>
      repo === "frontend" && action === "push" ? { ok: false, error: "rejected" } : { ok: true },
    );
    Object.assign(window.openfleet.git, { sync });
  });

  it("are of every repository, but push only what has something to push, and name what failed", async () => {
    sources.frontend = { ...source(), ahead: 2 };
    show();
    const fetch = (await screen.findByRole("button", { name: "Fetch" })) as HTMLButtonElement;
    await waitFor(() => expect(fetch.disabled).toBe(false));
    await userEvent.click(fetch);
    expect(sync.mock.calls).toEqual([["fetch", "backend"], ["fetch", "frontend"]]);
    sync.mockClear();
    await userEvent.click(await screen.findByRole("button", { name: "Push 2" }));
    expect(sync.mock.calls).toEqual([["push", "frontend"]]);
    expect((await screen.findByRole("alert")).textContent).toBe("frontend: rejected");
  });

  it("publish a new branch only from its own repository", async () => {
    sources.backend = { ...source(), branch: "topic", upstream: null, ahead: null, behind: null };
    show();
    const push = (await screen.findByRole("button", { name: "Push" })) as HTMLButtonElement;
    await waitFor(() => expect(push.title).toBe("Nothing to push."));
    expect(push.disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Publish topic" }));
    expect(sync.mock.calls).toEqual([["push", "backend"]]);
  });
});

it("follows a chat's file as it is staged, and closes it once it has no change", async () => {
  show();
  const chat = await open(INVOICE);
  await userEvent.click(within(chat).getByRole("button", { name: /^invoices\.py/ }));
  await screen.findByRole("region", { name: "Diff of app/routers/invoices.py" });
  tasks = [{ chat: "invoice", repos: [work("backend", { ahead: 0 })] }];
  act(() => void window.dispatchEvent(new Event("focus")));
  expect(await screen.findByText("Pick a file to see its changes.")).toBeTruthy();
  expect((await head(INVOICE)).textContent).toContain("nothing to land");
});
