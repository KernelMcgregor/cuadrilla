// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PullsResult } from "../src/main/forge";
import type { PullChatResult } from "../src/main/pullChat";
import type { GitGraph, GitHead } from "../src/main/git";
import type { RepoSummary } from "../src/main/repos";
import type { ServiceStatus } from "../src/main/service";
import type { SourceState, SyncAction, SyncResult } from "../src/main/source";
import type { TabId } from "../src/renderer/layout/model";
import { RevealContext } from "../src/renderer/layout/reveal";
import { TopBar } from "../src/renderer/layout/TopBar";
import { useHead } from "../src/renderer/layout/useHead";
import { onSelectAgent } from "../src/renderer/session/selection";
import { SourcePanel } from "../src/renderer/source/SourcePanel";
import type { LiveState } from "../src/renderer/tasks/state";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { graph } from "./fixtures/graph";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";
import { fakeTerminal } from "./fixtures/terminal";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

const CLEAN: SourceState = {
  branch: "main",
  head: "0123456",
  upstream: "origin/main",
  remotes: ["origin"],
  ahead: 0,
  behind: 0,
  changes: [],
  toPush: [],
  toPull: [],
};

const commit = (hash: string, message: string) => ({
  hash,
  message,
  author: "Dev",
  committerDate: "2026-12-01T10:00:00Z",
});

let current: LiveState | null;
let readSource: ReturnType<typeof vi.fn<() => Promise<SourceState | null>>>;
let sync: ReturnType<typeof vi.fn<(action: SyncAction) => Promise<SyncResult>>>;
let addRemote: ReturnType<typeof vi.fn<(url: string) => Promise<SyncResult>>>;
let call: ReturnType<typeof vi.fn<(method: string, path: string) => Promise<unknown>>>;
let readHead: ReturnType<typeof vi.fn<() => Promise<GitHead | null>>>;
let readPulls: ReturnType<typeof vi.fn<(project: string) => Promise<PullsResult>>>;
let reveal: ReturnType<typeof vi.fn<(id: TabId) => void>>;
let openPull: ReturnType<typeof vi.fn<(project: string, number: number) => Promise<PullChatResult>>>;
let startChat: ReturnType<typeof vi.fn<(branch: string) => void>>;

beforeEach(() => {
  current = null;
  readSource = vi.fn(async () => CLEAN);
  sync = vi.fn(async (): Promise<SyncResult> => ({ ok: true }));
  addRemote = vi.fn(async (): Promise<SyncResult> => ({ ok: true }));
  call = vi.fn(async () => ({}));
  readHead = vi.fn(async () => ({ branch: "main", toPush: 0, remote: true }));
  readPulls = vi.fn(async (): Promise<PullsResult> => ({
    ok: true,
    host: "github.com",
    pulls: [],
  }));
  reveal = vi.fn<(id: TabId) => void>();
  openPull = vi.fn(async (): Promise<PullChatResult> => ({ ok: true, branch: "pr-9" }));
  startChat = vi.fn<(branch: string) => void>();
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    forge: noForge(),
    dictation: fakeDictation().api,
    issues: noIssues(),
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      call,
      current: async () => current,
      watchEvents: () => () => {},
      watchChat: () => () => {},
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: {
      ...noGit(),
      graph: async () => graph(),
      head: readHead,
      source: readSource,
      sync,
      addRemote,
      pulls: readPulls,
      openPull,
    },
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

const LEAD = agent("lead-1a2b", {
  name: "fix-login",
  role: "lead",
  status: "running",
  branch: "fix-login-3f2a",
});

/** The top bar with the head it is given in the window. */
function Bar() {
  return (
    <TopBar
      folder={{ name: "my-app", path: "~/src/my-app" }}
      head={useHead(current)}
      state={current}
      onSearch={() => {}}
    />
  );
}

function show(state: LiveState = live([LEAD])) {
  current = state;
  return render(
    <RevealContext.Provider value={reveal}>
      <SourcePanel onStartChat={startChat} />
    </RevealContext.Provider>,
  );
}

const side = () => screen.getByRole("region", { name: "Source control" });
const button = (name: string) =>
  within(side()).getByRole("button", { name }) as HTMLButtonElement;

const OUTSIDE = {
  branch: "someone-else",
  number: 9,
  title: "Opened elsewhere",
  url: "https://github.com/my-org/my-app/pull/9",
  draft: false,
  checks: "passed" as const,
  unresolved: 0,
};

describe("SourcePanel", () => {
  it("shows the branch, its upstream and nothing to do", async () => {
    show();
    expect((await screen.findByTestId("source-branch")).textContent).toBe("main");
    expect(screen.getByText("origin/main · ↑0 ↓0")).toBeTruthy();
    expect(screen.getByText("No uncommitted changes.")).toBeTruthy();
    expect(screen.getByText("Nothing to push.")).toBeTruthy();
    expect(screen.getByText("Nothing to pull.")).toBeTruthy();
    // The graph is beside it.
    expect(await screen.findByText("c6 work")).toBeTruthy();
  });

  it("lists the changes and the commits to push and to pull", async () => {
    readSource.mockResolvedValue({
      ...CLEAN,
      ahead: 2,
      behind: 1,
      changes: [
        { path: "src/app.ts", from: null, kind: "modified", staged: true, unstaged: false },
        { path: "notes.md", from: null, kind: "untracked", staged: false, unstaged: true },
      ],
      toPush: [commit("a".repeat(40), "mine two"), commit("b".repeat(40), "mine one")],
      toPull: [commit("c".repeat(40), "theirs")],
    });
    show();
    const changes = await screen.findByRole("region", { name: "Changes" });
    const rows = within(changes).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual(["Msrc/app.tsstaged", "Unotes.md"]);
    expect(within(rows[0]).getByLabelText("Modified")).toBeTruthy();

    const toPush = screen.getByRole("region", { name: "To push" });
    expect(within(toPush).getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      "mine two",
      "mine one",
    ]);
    const toPull = screen.getByRole("region", { name: "To pull" });
    expect(within(toPull).getByText("theirs")).toBeTruthy();
  });

  it("says how many more commits there are than it lists", async () => {
    readSource.mockResolvedValue({ ...CLEAN, ahead: 52, toPush: [commit("a".repeat(40), "one")] });
    show();
    expect(await screen.findByText("and 51 more")).toBeTruthy();
  });

  it("pushes, says so, and reads the folder and the top bar again", async () => {
    readSource.mockResolvedValue({ ...CLEAN, ahead: 1, toPush: [commit("a".repeat(40), "mine")] });
    current = live([LEAD]);
    render(
      <RevealContext.Provider value={reveal}>
        <Bar />
        <SourcePanel onStartChat={startChat} />
      </RevealContext.Provider>,
    );
    const push = await within(await screen.findByRole("region", { name: "Source control" }))
      .findByRole("button", { name: "Push" });
    await waitFor(() => expect(readHead).toHaveBeenCalled());
    const [sources, heads] = [readSource.mock.calls.length, readHead.mock.calls.length];
    readSource.mockResolvedValue(CLEAN);

    await userEvent.click(push);
    expect(sync).toHaveBeenCalledWith("push", undefined);
    expect(await screen.findByText("Pushed.")).toBeTruthy();
    await waitFor(() => expect(readSource.mock.calls.length).toBeGreaterThan(sources));
    await waitFor(() => expect(readHead.mock.calls.length).toBeGreaterThan(heads));
    expect(await screen.findByText("Nothing to push.")).toBeTruthy();
  });

  it("disables the buttons while one runs", async () => {
    let finish!: (result: SyncResult) => void;
    sync.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    show();
    const fetch = await within(side()).findByRole("button", { name: "Fetch" });
    await userEvent.click(fetch);
    expect(screen.getByRole("status").textContent).toBe("Fetching…");
    for (const name of ["Fetch", "Pull", "Push"]) {
      expect(button(name).disabled).toBe(true);
    }
    await act(async () => finish({ ok: true }));
    expect(button("Pull").disabled).toBe(false);
  });

  it("shows git's reason when a pull fails", async () => {
    sync.mockResolvedValue({ ok: false, error: "fatal: Not possible to fast-forward, aborting." });
    show();
    await userEvent.click(await within(side()).findByRole("button", { name: "Pull" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "fatal: Not possible to fast-forward, aborting.",
    );
  });

  it("offers to publish a branch that isn't on the remote, and can't pull it", async () => {
    const unpublished = { branch: "fix-login-3f2a", upstream: null, ahead: null, behind: null };
    readSource.mockResolvedValue({ ...CLEAN, ...unpublished });
    show();
    expect(await screen.findByText("Not on a remote yet")).toBeTruthy();
    expect(button("Pull").disabled).toBe(true);
    expect(button("Pull").title).toBe("This branch isn't on a remote yet.");
    await userEvent.click(button("Publish"));
    expect(sync).toHaveBeenCalledWith("push", undefined);
    // Without an upstream there is nothing to count.
    expect(screen.queryByRole("region", { name: "To push" })).toBeNull();
  });

  it("can't fetch, pull or push without a remote", async () => {
    const lonely = { upstream: null, remotes: [], ahead: null, behind: null };
    readSource.mockResolvedValue({ ...CLEAN, ...lonely });
    show();
    expect(await screen.findByText("No remote")).toBeTruthy();
    for (const name of ["Fetch", "Pull", "Push"]) {
      expect(button(name).disabled).toBe(true);
      expect(button(name).title).toBe("This folder has no remote.");
    }
  });

  it("offers to add a remote, and says Publish pushes to it", async () => {
    const lonely = { upstream: null, remotes: [], ahead: null, behind: null };
    readSource.mockResolvedValue({ ...CLEAN, ...lonely });
    show();
    const field = (await within(side()).findByLabelText("Remote URL")) as HTMLInputElement;
    expect(button("Add remote").disabled).toBe(true);
    await userEvent.type(field, "https://github.com/my-org/my-app.git");
    const reads = readSource.mock.calls.length;
    readSource.mockResolvedValue({ ...CLEAN, ...lonely, remotes: ["origin"] });

    await userEvent.click(button("Add remote"));
    expect(addRemote).toHaveBeenCalledWith("https://github.com/my-org/my-app.git", undefined);
    expect(await screen.findByText("Added origin. Publish pushes your branch to it.")).toBeTruthy();
    await waitFor(() => expect(readSource.mock.calls.length).toBeGreaterThan(reads));
    // With origin, the field goes and Push publishes.
    await waitFor(() => expect(within(side()).queryByLabelText("Remote URL")).toBeNull());
    expect(button("Publish").disabled).toBe(false);
  });

  it("says why a remote can't be added", async () => {
    addRemote.mockResolvedValue({ ok: false, error: "That isn't a remote URL." });
    readSource.mockResolvedValue({ ...CLEAN, upstream: null, remotes: [], ahead: null });
    show();
    await userEvent.type(await within(side()).findByLabelText("Remote URL"), "two words");
    await userEvent.click(button("Add remote"));
    expect((await screen.findByRole("alert")).textContent).toBe("That isn't a remote URL.");
  });

  it("offers to initialize Git in a folder without it", async () => {
    readSource.mockResolvedValue(null);
    show();
    expect(await screen.findByText(/This folder has no Git/)).toBeTruthy();
    await userEvent.click(button("Initialize Git"));
    expect(call).toHaveBeenCalledWith("POST", "/api/projects/my-app/init-git");
  });

  it("says why Git couldn't be initialized", async () => {
    readSource.mockResolvedValue(null);
    call.mockRejectedValue(new Error("lead-1a2b has a queued or running turn: stop it first"));
    show();
    await userEvent.click(await within(side()).findByRole("button", { name: "Initialize Git" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "lead-1a2b has a queued or running turn: stop it first",
    );
    expect(button("Initialize Git").disabled).toBe(false);
  });

  it("lists each chat's branch, and opens the chat", async () => {
    const worker = agent("worker-9c8d", { parent_id: "lead-1a2b", branch: "orch/worker-9c8d" });
    show(live([LEAD, worker]));
    const chats = await screen.findByRole("region", { name: "Chats' branches" });
    const rows = within(chats).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByText("fix-login-3f2a")).toBeTruthy();

    const selected: (string | null)[] = [];
    const stop = onSelectAgent((id) => selected.push(id));
    await userEvent.click(within(rows[0]).getByRole("button"));
    stop();
    expect(selected).toEqual(["lead-1a2b"]);
    expect(reveal).toHaveBeenCalledWith("chat");
  });

  it("lists the open pull requests, their checks and the comments waiting for you", async () => {
    readPulls.mockResolvedValue({
      ok: true,
      host: "github.com",
      pulls: [
        {
          branch: "fix-login-3f2a",
          number: 7,
          title: "Fix the login",
          url: "https://github.com/my-org/my-app/pull/7",
          draft: false,
          checks: "failed",
          unresolved: 2,
        },
        {
          branch: "someone-else",
          number: 9,
          title: "Opened elsewhere",
          url: "https://github.com/my-org/my-app/pull/9",
          draft: true,
          checks: "passed",
          unresolved: 0,
        },
      ],
    });
    show();
    const list = await screen.findByRole("region", { name: "Pull requests" });
    const mine = await within(list).findByRole("listitem", { name: "#7 Fix the login" });
    expect(within(mine).getByText("Checks failed")).toBeTruthy();
    expect(within(mine).getByText("2 comments wait for you")).toBeTruthy();
    const theirs = within(list).getByRole("listitem", { name: "#9 Opened elsewhere" });
    expect(within(theirs).getByText("draft")).toBeTruthy();
    expect(within(theirs).queryByText(/wait/)).toBeNull();
    // A chat's pull request opens in that chat's Pull request tab; any other, as a new chat.
    expect(within(mine).queryByRole("button", { name: "Open as chat" })).toBeNull();
    expect(within(theirs).getAllByRole("button")).toHaveLength(1);
    await userEvent.click(within(mine).getByRole("button"));
    expect(reveal).toHaveBeenCalledWith("pr");

    // The chat's row shows its pull request too.
    const chats = screen.getByRole("region", { name: "Chats' branches" });
    expect(within(chats).getByText("#7")).toBeTruthy();
  });

  it("opens a pull request from outside the app as a new chat on its fetched branch", async () => {
    readPulls.mockResolvedValue({ ok: true, host: "github.com", pulls: [OUTSIDE] });
    show();
    const row = await screen.findByRole("listitem", { name: "#9 Opened elsewhere" });
    await userEvent.click(within(row).getByRole("button", { name: "Open as chat" }));
    expect(openPull).toHaveBeenCalledWith("my-app", 9);
    expect(startChat).toHaveBeenCalledWith("pr-9");
  });

  it("says why a pull request can't be opened as a chat, and opens nothing", async () => {
    openPull.mockResolvedValue({ ok: false, error: "Couldn't fetch the head of #9 from origin." });
    readPulls.mockResolvedValue({ ok: true, host: "github.com", pulls: [OUTSIDE] });
    show();
    const row = await screen.findByRole("listitem", { name: "#9 Opened elsewhere" });
    await userEvent.click(within(row).getByRole("button", { name: "Open as chat" }));
    expect(await within(row).findByText("Couldn't fetch the head of #9 from origin.")).toBeTruthy();
    expect(startChat).not.toHaveBeenCalled();
    const again = within(row).getByRole("button", { name: "Open as chat" }) as HTMLButtonElement;
    expect(again.disabled).toBe(false);
  });

  it("says why the pull requests can't be read", async () => {
    readPulls.mockResolvedValue({ ok: false, error: "Sign in to GitHub with gh auth login." });
    show();
    const list = await screen.findByRole("region", { name: "Pull requests" });
    expect(await within(list).findByText("Sign in to GitHub with gh auth login.")).toBeTruthy();
  });
});

describe("SourcePanel with several repositories", () => {
  const repo = (name: string, fields: Partial<RepoSummary> = {}): RepoSummary => ({
    name,
    branch: "main",
    head: "0123456",
    ahead: 0,
    behind: 0,
    changes: 0,
    ...fields,
  });
  const change = (path: string) =>
    ({ path, from: null, kind: "modified", staged: false, unstaged: true }) as const;
  const FRONT = repo("frontend", { ahead: 1, changes: 3 });
  const BACK = repo("backend", { branch: "feat/auth" });
  let sources: ReturnType<typeof vi.fn<(repo?: string) => Promise<SourceState | null>>>;
  let graphs: ReturnType<typeof vi.fn<(project: string, repo?: string) => Promise<GitGraph>>>;
  let listed: RepoSummary[];

  const folder = () => {
    const state = live([agent("lead-1a2b", { role: "lead", branch: "" })]);
    Object.assign(state.projects[0], {
      base_branch: "",
      git: false,
      repos: listed.map(({ name, branch }) => ({ name, path: `~/src/my-app/${name}`, branch })),
    });
    return state;
  };
  const list = () => screen.findByRole("region", { name: "Repositories" });

  beforeEach(() => {
    listed = [BACK, FRONT];
    sources = vi.fn(async (name?: string) => ({
      ...CLEAN,
      branch: name === "backend" ? "feat/auth" : "main",
      changes: [change(`${name}.ts`)],
    }));
    graphs = vi.fn(async () => graph());
    Object.assign(window.openfleet.git, {
      repos: async () => listed,
      source: sources,
      graph: graphs,
      pulls: async (_project: string, name?: string): Promise<PullsResult> => ({
        ok: true,
        host: "github.com",
        pulls: [{ ...OUTSIDE, title: `Of ${name}` }],
      }),
    });
  });

  it("lists them with their branch and state, those with something to do first", async () => {
    show(folder());
    const rows = within(await list()).getAllByRole("button");
    expect(rows.map((row) => row.textContent)).toEqual([
      "frontendmain↑1 to push · 3 changes",
      "backendfeat/authup to date",
    ]);
    expect(rows[0].getAttribute("aria-current")).toBe("true");
  });

  it("shows the picked one alone: its branch, changes, graph and pull requests", async () => {
    show(folder());
    await screen.findByText("frontend.ts");
    await userEvent.click(within(await list()).getByRole("button", { name: /backend/ }));
    expect(await screen.findByText("backend.ts")).toBeTruthy();
    expect(screen.queryByText("frontend.ts")).toBeNull();
    expect(screen.getByTestId("source-branch").textContent).toBe("feat/auth");
    expect(await screen.findByText("Of backend")).toBeTruthy();
    expect(graphs).toHaveBeenLastCalledWith("my-app", "backend");
    await userEvent.click(button("Fetch"));
    expect(sync).toHaveBeenCalledWith("fetch", "backend");
    // A chat has no branch in one of them yet (#585).
    expect(screen.queryByRole("button", { name: "Open as chat" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Chats' branches" })).toBeNull();
  });

  it("switches between them and to all of them", async () => {
    show(folder());
    await userEvent.click(await screen.findByRole("button", { name: "frontend" }));
    const items = within(screen.getByRole("menu", { name: "Repository" })).getAllByRole(
      "menuitemcheckbox",
    );
    expect(items.map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([
      ["frontend3 changes", "true"],
      ["backend", "false"],
      ["All repositories", "false"],
    ]);
    await userEvent.click(items[2]);
    for (const name of ["frontend", "backend"]) {
      const section = screen.getByRole("region", { name });
      expect(await within(section).findByText(`${name}.ts`)).toBeTruthy();
      expect(await within(section).findByText(`Of ${name}`)).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "Fetch" })).toBeNull();
  });

  it("keeps their order while you work, and drops one that is gone", async () => {
    show(folder());
    await list();
    listed = [repo("backend", { changes: 1 }), repo("frontend"), repo("app")];
    act(() => void window.dispatchEvent(new Event("focus")));
    await screen.findByRole("button", { name: /^app/ });
    const names = async () =>
      within(await list())
        .getAllByRole("button")
        .map((row) => row.querySelector(".name")?.textContent);
    expect(await names()).toEqual(["frontend", "backend", "app"]);
    listed = [repo("app"), repo("backend")];
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(async () => expect(await names()).toEqual(["backend", "app"]));
    expect(await screen.findByText("backend.ts")).toBeTruthy();
  });

  it("says only that it reads until the repositories are read", async () => {
    let answer!: (repos: RepoSummary[]) => void;
    window.openfleet.git.repos = () => new Promise((resolve) => (answer = resolve));
    show(folder());
    expect(await screen.findByText("Reading Git…")).toBeTruthy();
    await act(async () => {});
    expect(sources).not.toHaveBeenCalled();
    expect(graphs).not.toHaveBeenCalled();
    await act(async () => answer(listed));
    expect(await list()).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps what runs in one, and how it went, while another shows", async () => {
    let finish!: (result: SyncResult) => void;
    sync.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    show(folder());
    const pick = async (name: string) =>
      userEvent.click(within(await list()).getByRole("button", { name: new RegExp(`^${name}`) }));
    await userEvent.click(await within(side()).findByRole("button", { name: "Push" }));
    await pick("backend");
    expect((await within(side()).findByRole("button", { name: "Push" }) as HTMLButtonElement).disabled).toBe(false);
    await pick("frontend");
    expect((await within(side()).findByRole("button", { name: "Push" }) as HTMLButtonElement).disabled).toBe(true);
    await pick("backend");
    await act(async () => finish({ ok: false, error: "rejected" }));
    expect(screen.queryByText("rejected")).toBeNull();
    await pick("frontend");
    expect((await screen.findByRole("alert")).textContent).toBe("rejected");
  });

  it("shows no list for a folder that holds one, and no Initialize Git", async () => {
    listed = [FRONT];
    show(folder());
    expect((await screen.findByTestId("source-branch")).textContent).toBe("main");
    expect(screen.queryByRole("region", { name: "Repositories" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Initialize Git" })).toBeNull();
  });

  it("says how many there are in the top bar in place of a branch", async () => {
    readHead.mockResolvedValue(null);
    current = folder();
    render(<Bar />);
    expect(screen.getByTestId("repos").textContent).toBe("2 repositories");
    expect(screen.queryByTestId("branch")).toBeNull();
  });
});
