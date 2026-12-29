// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BranchList, LocalBranch } from "../src/main/branches";
import type { FileDiff, Side } from "../src/main/fileDiff";
import type { PullsResult, PullSummary } from "../src/main/forge";
import type { PullChatResult } from "../src/main/pullChat";
import type { GitGraph, GitHead } from "../src/main/git";
import type { RepoSummary } from "../src/main/repos";
import type { ServiceStatus } from "../src/main/service";
import type { Change, SourceState, SyncAction, SyncResult } from "../src/main/source";
import type { TabId } from "../src/renderer/layout/model";
import { RevealContext } from "../src/renderer/layout/reveal";
import { TopBar } from "../src/renderer/layout/TopBar";
import { useHead } from "../src/renderer/layout/useHead";
import { askCommit } from "../src/renderer/graph/asked";
import { onSelectAgent } from "../src/renderer/session/selection";
import { keepPage } from "../src/renderer/source/Side";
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

// Monaco draws nothing in jsdom: what it is given is what counts here.
const drawn = vi.hoisted(() => ({
  show: vi.fn(),
  split: vi.fn(),
  dark: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock("../src/renderer/source/monaco", () => ({
  createDiff: (host: HTMLElement, _options: unknown, onCounts: (counts: object) => void) => ({
    ...drawn,
    show: (shown: { hunks: string[] }) => {
      drawn.show(shown);
      onCounts({ added: 3, removed: 1 });
      return shown.hunks.map(() => host.appendChild(document.createElement("div")));
    },
  }),
}));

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
  stashes: [],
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
let openPull: ReturnType<typeof vi.fn<(project: string, number: number, repo?: string) => Promise<PullChatResult>>>;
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

afterEach(() => {
  cleanup();
  act(() => askCommit(null));
  keepPage("changes");
});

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
/** Beside the sidebar. */
const initialize = () =>
  screen.getByRole("button", { name: "Initialize Git" }) as HTMLButtonElement;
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
  review: null,
};

describe("SourcePanel", () => {
  it("shows the branch, its upstream and nothing to do", async () => {
    show();
    expect((await screen.findByTestId("source-branch")).textContent).toBe("main");
    expect(screen.getByText("origin/main")).toBeTruthy();
    expect(screen.getByText("Up to date")).toBeTruthy();
    expect(screen.getByText("No uncommitted changes")).toBeTruthy();
    for (const name of ["To push", "To pull", "Staged"])
      expect(screen.queryByRole("region", { name })).toBeNull();
    // Nothing to commit, so no message to write.
    expect(screen.queryByRole("textbox", { name: "Commit message" })).toBeNull();
    expect(screen.getByText("Pick a file to see its changes.")).toBeTruthy();
  });

  it("goes to the history and back, and opens on the page shown last", async () => {
    const { unmount } = show();
    await screen.findByTestId("source-branch");
    await userEvent.click(await screen.findByRole("button", { name: "History" }));
    expect(await screen.findByText("c6 work")).toBeTruthy();
    expect(screen.queryByTestId("source-branch")).toBeNull();
    // Its place is taken by the way back, which has the focus.
    expect(document.activeElement).toBe(button("Changes"));
    unmount();
    show();
    expect(await screen.findByText("c6 work")).toBeTruthy();
    await userEvent.click(button("Changes"));
    expect(await screen.findByTestId("source-branch")).toBeTruthy();
    expect(screen.queryByText("c6 work")).toBeNull();
  });

  it("lists the changes and the commits to push and to pull", async () => {
    readSource.mockResolvedValue({
      ...CLEAN,
      ahead: 2,
      behind: 1,
      changes: [
        { path: "src/app.ts", from: null, staged: "modified", unstaged: "deleted" },
        { path: "notes.md", from: null, staged: null, unstaged: "untracked" },
      ],
      toPush: [commit("a".repeat(40), "mine two"), commit("b".repeat(40), "mine one")],
      toPull: [commit("c".repeat(40), "theirs")],
    });
    show();
    // A file staged and changed again since is in both groups.
    const texts = (name: string) =>
      within(screen.getByRole("region", { name }))
        .getAllByRole("listitem")
        .map((row) => row.textContent);
    await screen.findByRole("region", { name: "Staged" });
    expect(texts("Staged")).toEqual(["app.tssrcM"]);
    expect(texts("Changes")).toEqual(["app.tssrcD", "notes.mdU"]);
    expect(screen.getByRole("img", { name: "Untracked" })).toBeTruthy();
    expect(screen.getByText("2 commits to push, 1 to pull")).toBeTruthy();
    expect(button("Push 2")).toBeTruthy();
    expect(button("Pull 1")).toBeTruthy();

    const toPush = screen.getByRole("region", { name: "To push" });
    expect(within(toPush).getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      "aaaaaaamine two",
      "bbbbbbbmine one",
    ]);
    const toPull = screen.getByRole("region", { name: "To pull" });
    expect(within(toPull).getByText("theirs")).toBeTruthy();
  });

  it("says how many more commits there are than it lists", async () => {
    readSource.mockResolvedValue({ ...CLEAN, ahead: 52, toPush: [commit("a".repeat(40), "one")] });
    show();
    expect(await screen.findByText("and 51 more")).toBeTruthy();
  });

  it("pushes, and reads the folder and the top bar again", async () => {
    readSource.mockResolvedValue({ ...CLEAN, ahead: 1, toPush: [commit("a".repeat(40), "mine")] });
    current = live([LEAD]);
    render(
      <RevealContext.Provider value={reveal}>
        <Bar />
        <SourcePanel onStartChat={startChat} />
      </RevealContext.Provider>,
    );
    const push = await within(await screen.findByRole("region", { name: "Source control" }))
      .findByRole("button", { name: "Push 1" });
    await waitFor(() => expect(readHead).toHaveBeenCalled());
    const [sources, heads] = [readSource.mock.calls.length, readHead.mock.calls.length];
    readSource.mockResolvedValue(CLEAN);

    await userEvent.click(push);
    expect(sync).toHaveBeenCalledWith("push", undefined);
    await waitFor(() => expect(readSource.mock.calls.length).toBeGreaterThan(sources));
    await waitFor(() => expect(readHead.mock.calls.length).toBeGreaterThan(heads));
    expect(await screen.findByText("Up to date")).toBeTruthy();
  });

  it("disables the buttons while one runs", async () => {
    let finish!: (result: SyncResult) => void;
    sync.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    show();
    const fetch = await within(side()).findByRole("button", { name: "Fetch" });
    await userEvent.click(fetch);
    // The button that runs says so.
    for (const name of ["Fetching…", "Pull", "Push"]) {
      expect(button(name).disabled).toBe(true);
    }
    await act(async () => finish({ ok: true }));
    expect(button("Fetch").disabled).toBe(false);
    expect(button("Pull").disabled).toBe(false);
    expect(screen.queryByText("Fetched.")).toBeNull();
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

  it("offers to add a remote, then to publish to it", async () => {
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
    expect(await screen.findByText(/once this folder has Git/)).toBeTruthy();
    await userEvent.click(initialize());
    expect(call).toHaveBeenCalledWith("POST", "/api/projects/my-app/init-git");
    // In place of the branches, which there are none of.
    expect(within(side()).queryByRole("button", { name: "Initialize Git" })).toBeNull();
    // Nor a history to go to.
    expect(within(side()).queryByRole("button", { name: "History" })).toBeNull();
  });

  it("says why Git couldn't be initialized", async () => {
    readSource.mockResolvedValue(null);
    call.mockRejectedValue(new Error("lead-1a2b has a queued or running turn: stop it first"));
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Initialize Git" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "lead-1a2b has a queued or running turn: stop it first",
    );
    expect(initialize().disabled).toBe(false);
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
    await userEvent.click(within(rows[0]).getByRole("button", { name: /^fix-login-3f2a/ }));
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
          review: null,
        },
        {
          branch: "someone-else",
          number: 9,
          title: "Opened elsewhere",
          url: "https://github.com/my-org/my-app/pull/9",
          draft: true,
          checks: "passed",
          unresolved: 0,
          review: null,
        },
      ],
    });
    show();
    const list = await screen.findByRole("region", { name: "Pull requests" });
    const mine = await within(list).findByRole("listitem", { name: "#7 Fix the login" });
    // A comment for you says more than the checks.
    expect(within(mine).getByText("2 comments for you")).toBeTruthy();
    const theirs = within(list).getByRole("listitem", { name: "#9 Opened elsewhere" });
    expect(within(theirs).getByText("draft")).toBeTruthy();
    expect(within(theirs).queryByText(/comment/)).toBeNull();
    // A chat's pull request opens in that chat's Pull request tab; any other, as a new chat.
    expect(within(theirs).getByRole("button").title).toBe("Open #9 as a chat");
    await userEvent.click(within(mine).getByRole("button"));
    expect(reveal).toHaveBeenCalledWith("pr");

    // The chat's row shows its pull request too.
    const chats = screen.getByRole("region", { name: "Chats' branches" });
    expect(within(chats).getByText("PR #7")).toBeTruthy();
  });

  it.each([
    [{ review: "approved" }, "approved"],
    [{ review: "approved", checks: "pending" }, "checks running"],
    [{ review: "changes_requested" }, "changes requested"],
    [{ review: "approved", unresolved: 1 }, "1 comment for you"],
    [{ checks: "none" }, "No CI"],
  ] as [Partial<PullSummary>, string][])("says what one waits for: %o", async (fields, words) => {
    readPulls.mockResolvedValue({
      ok: true,
      host: "github.com",
      pulls: [{ ...OUTSIDE, ...fields }],
    });
    show();
    const row = await screen.findByRole("listitem", { name: "#9 Opened elsewhere" });
    expect(row.textContent).toBe(`#9 Opened elsewhere${words}`);
  });

  it("opens a pull request from outside the app as a new chat on its fetched branch", async () => {
    readPulls.mockResolvedValue({ ok: true, host: "github.com", pulls: [OUTSIDE] });
    show();
    const row = await screen.findByRole("listitem", { name: "#9 Opened elsewhere" });
    await userEvent.click(within(row).getByRole("button"));
    expect(openPull).toHaveBeenCalledWith("my-app", 9, undefined);
    expect(startChat).toHaveBeenCalledWith("pr-9", undefined);
  });

  it("says why a pull request can't be opened as a chat, and opens nothing", async () => {
    openPull.mockResolvedValue({ ok: false, error: "Couldn't fetch the head of #9 from origin." });
    readPulls.mockResolvedValue({ ok: true, host: "github.com", pulls: [OUTSIDE] });
    show();
    const row = await screen.findByRole("listitem", { name: "#9 Opened elsewhere" });
    await userEvent.click(within(row).getByRole("button"));
    expect(await within(row).findByText("Couldn't fetch the head of #9 from origin.")).toBeTruthy();
    expect(startChat).not.toHaveBeenCalled();
    const again = within(row).getByRole("button") as HTMLButtonElement;
    expect(again.disabled).toBe(false);
  });

  it("says why the pull requests can't be read", async () => {
    readPulls.mockResolvedValue({ ok: false, error: "Sign in to GitHub with gh auth login." });
    show();
    const list = await screen.findByRole("region", { name: "Pull requests" });
    expect(await within(list).findByText("Sign in to GitHub with gh auth login.")).toBeTruthy();
    // Once: in its own section, not over the graph too.
    expect(screen.getAllByText("Sign in to GitHub with gh auth login.")).toHaveLength(1);
  });

  it("offers to sign in where the pull requests would be", async () => {
    const error = "GitHub needs a sign-in: run `gh auth login`.";
    readPulls.mockResolvedValue({ ok: false, error });
    show();
    const list = await screen.findByRole("region", { name: "Pull requests" });
    expect(await within(list).findByRole("button", { name: "Sign in to GitHub" })).toBeTruthy();
    expect(screen.getAllByText(error)).toHaveLength(1);
  });
});

describe("Stage, discard and commit", () => {
  const ok: SyncResult = { ok: true };
  const stage = vi.fn(async (_paths: string[], _repo?: string): Promise<SyncResult> => ok);
  const unstage = vi.fn(async (_paths: string[], _repo?: string): Promise<SyncResult> => ok);
  const discard = vi.fn(async (_path: string, _repo?: string): Promise<SyncResult> => ok);
  const commitStaged = vi.fn(async (_message: string, _repo?: string): Promise<SyncResult> => ok);
  const box = () =>
    screen.findByRole("textbox", { name: "Commit message" }) as Promise<HTMLTextAreaElement>;

  beforeEach(() => {
    for (const each of [stage, unstage, discard, commitStaged]) {
      each.mockReset();
      each.mockResolvedValue(ok);
    }
    Object.assign(window.openfleet.git, { stage, unstage, discard, commit: commitStaged });
    readSource.mockResolvedValue({
      ...CLEAN,
      changes: [
        { path: "src/a.ts", from: null, staged: "modified", unstaged: null },
        { path: "src/b.ts", from: null, staged: null, unstaged: "modified" },
        { path: "new.ts", from: null, staged: null, unstaged: "untracked" },
      ],
    });
  });

  it("stages and unstages a file, or all of them", async () => {
    show();
    await box();
    const reads = readSource.mock.calls.length;
    await userEvent.click(button("Stage src/b.ts"));
    expect(stage).toHaveBeenLastCalledWith(["src/b.ts"], undefined);
    await waitFor(() => expect(readSource.mock.calls.length).toBeGreaterThan(reads));
    await userEvent.click(button("Stage all"));
    expect(stage).toHaveBeenLastCalledWith(["src/b.ts", "new.ts"], undefined);
    await userEvent.click(button("Unstage src/a.ts"));
    expect(unstage).toHaveBeenLastCalledWith(["src/a.ts"], undefined);
  });

  it("discards only once you say so", async () => {
    show();
    await box();
    await userEvent.click(button("Discard changes to src/b.ts"));
    let dialog = screen.getByRole("dialog", { name: "Discard changes to b.ts?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(discard).not.toHaveBeenCalled();
    await userEvent.click(button("Discard changes to new.ts"));
    dialog = screen.getByRole("dialog", { name: "Delete new.ts?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Move to Trash" }));
    expect(discard).toHaveBeenCalledWith("new.ts", undefined);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  const description = () =>
    screen.getByRole("textbox", { name: "Commit description" }) as HTMLTextAreaElement;

  it("commits a subject alone with Ctrl+Enter, and empties the box", async () => {
    show();
    await userEvent.type(await box(), "Fix the login{Enter}");
    expect(commitStaged).not.toHaveBeenCalled();
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(commitStaged).toHaveBeenCalledWith("Fix the login", undefined);
    await waitFor(async () => expect((await box()).value).toBe(""));
  });

  it("commits a subject and a body with a blank line between, from the body too", async () => {
    show();
    await userEvent.type(await box(), "Fix the login");
    await userEvent.type(description(), "It failed twice.{Enter}So retry.");
    expect(commitStaged).not.toHaveBeenCalled();
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(commitStaged).toHaveBeenCalledWith(
      "Fix the login\n\nIt failed twice.\nSo retry.",
      undefined,
    );
    await waitFor(() => expect(description().value).toBe(""));
  });

  it("splits a whole message pasted into the subject", async () => {
    show();
    await userEvent.click(await box());
    await userEvent.paste("Fix the login\n\nIt failed twice.\n");
    expect((await box()).value).toBe("Fix the login");
    expect(description().value).toBe("It failed twice.");
  });

  it("keeps the message and says why when the commit fails", async () => {
    commitStaged.mockResolvedValue({ ok: false, error: "lint failed" });
    show();
    await userEvent.type(await box(), "Fix{Control>}{Enter}{/Control}");
    expect((await screen.findByRole("alert")).textContent).toBe("lint failed");
    expect((await box()).value).toBe("Fix");
  });
});

describe("The branches", () => {
  const branch = (name: string, fields: Partial<LocalBranch> = {}): LocalBranch => ({
    name,
    head: "a".repeat(40),
    current: false,
    worktree: false,
    pushed: name,
    ...fields,
  });
  let list: BranchList;
  let calls: Record<"switchBranch" | "createBranch" | "renameBranch" | "deleteBranch", ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<SyncResult>>>>;
  let onlyOn: number | null;

  beforeEach(() => {
    list = {
      local: [
        branch("main", { current: true }),
        branch("topic"),
        branch("fix-login-3f2a", { worktree: true }),
        branch("elsewhere", { worktree: true }),
      ],
      remote: [{ name: "origin/theirs", head: "b".repeat(40) }],
    };
    onlyOn = 0;
    const ok = () => vi.fn(async (): Promise<SyncResult> => ({ ok: true }));
    calls = { switchBranch: ok(), createBranch: ok(), renameBranch: ok(), deleteBranch: ok() };
    Object.assign(window.openfleet.git, {
      ...calls,
      branches: async () => list,
      onlyOnBranch: async () => onlyOn,
    });
  });

  const open = async () => {
    await userEvent.click(await screen.findByTestId("source-branch"));
    const menu = screen.getByRole("dialog", { name: "Branches" });
    await within(menu).findByRole("button", { name: /^main/ });
    return menu;
  };
  const row = (menu: HTMLElement, name: string | RegExp) =>
    within(menu).getByRole("button", { name }) as HTMLButtonElement;

  it("lists the local and the remote ones, and switches to one", async () => {
    show();
    const menu = await open();
    const rows = (name: string) =>
      within(within(menu).getByRole("region", { name })).getAllByRole("listitem");
    expect(rows("Local").map((each) => each.textContent)).toEqual([
      "main",
      "topic",
      "elsewhereworktree",
    ]);
    expect(rows("Chats").map((each) => each.textContent)).toEqual(["fix-login-3f2a"]);
    expect(rows("Remote").map((each) => each.textContent)).toEqual(["origin/theirs"]);
    expect(row(menu, "main").getAttribute("aria-current")).toBe("true");
    await userEvent.click(row(menu, "topic"));
    expect(calls.switchBranch).toHaveBeenCalledWith("topic", undefined);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows each one's pull request, review and checks", async () => {
    const pull = { ...OUTSIDE, branch: "topic", number: 7, review: "approved" as const };
    readPulls.mockResolvedValue({
      ok: true,
      host: "github.com",
      pulls: [
        pull,
        { ...pull, branch: "fix-login-3f2a", number: 8, review: "changes_requested", checks: "failed" },
        { ...pull, branch: "theirs", number: 9, review: null, checks: "none" },
      ],
    });
    Object.assign(window.openfleet.git, {
      branchChecks: async () => ({ main: "none", elsewhere: "unknown" }),
    });
    list.local.push(branch("mine", { pushed: "theirs" }));
    show();
    const menu = await open();
    await within(menu).findByText("#7");
    const text = (name: RegExp) => row(menu, name).textContent;
    await waitFor(() => expect(text(/^main/)).toBe("mainNo CI"));
    expect(text(/^topic/)).toBe("topic#7approvedchecks passed");
    expect(text(/^fix-login/)).toBe("fix-login-3f2a#8changes requestedchecks failed");
    expect(text(/^origin/)).toBe("origin/theirs#9No CI");
    expect(text(/^elsewhere/)).toBe("elsewhereworktree");
    expect(text(/^mine/)).toBe("mine#9No CI");
  });

  it("filters them, moves with the arrows and closes on Escape", async () => {
    show();
    const menu = await open();
    await userEvent.keyboard("THEI");
    expect(within(menu).queryByRole("button", { name: "topic" })).toBeNull();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement).toBe(row(menu, "origin/theirs"));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("source-branch"));
  });

  it("opens a chat from its branch, and never changes it", async () => {
    show();
    const menu = await open();
    expect(row(menu, /^elsewhere/).disabled).toBe(true);
    for (const name of ["fix-login-3f2a", "elsewhere"])
      expect(within(menu).queryByRole("button", { name: `Delete ${name}` })).toBeNull();
    expect(within(menu).queryByRole("button", { name: "Delete main" })).toBeNull();
    await userEvent.click(row(menu, /^fix-login-3f2a/));
    expect(calls.switchBranch).not.toHaveBeenCalled();
    expect(reveal).toHaveBeenCalledWith("chat");
  });

  it("shows git's reason when a switch fails", async () => {
    calls.switchBranch.mockResolvedValue({ ok: false, error: "error: in the way:\na.txt" });
    show();
    await userEvent.click(row(await open(), "topic"));
    expect((await screen.findByRole("alert")).textContent).toBe("error: in the way:\na.txt");
  });

  it("creates one, with the reason in the dialog when it can't", async () => {
    calls.createBranch.mockResolvedValueOnce({ ok: false, error: "a..b can't be a branch's name." });
    show();
    await open();
    await userEvent.keyboard("a..b");
    await userEvent.click(screen.getByRole("button", { name: "New branch…" }));
    const dialog = screen.getByRole("dialog", { name: "New branch" });
    // What the filter didn't find is the name to give.
    const name = within(dialog).getByLabelText("Name") as HTMLInputElement;
    expect(name.value).toBe("a..b");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect((await screen.findByRole("alert")).textContent).toBe("a..b can't be a branch's name.");
    await userEvent.clear(name);
    await userEvent.type(name, "fix{Enter}");
    expect(calls.createBranch).toHaveBeenLastCalledWith("fix", undefined);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("renames one", async () => {
    show();
    await userEvent.click(row(await open(), "Rename topic"));
    const dialog = screen.getByRole("dialog", { name: "Rename branch" });
    const rename = within(dialog).getByRole("button", { name: "Rename" }) as HTMLButtonElement;
    expect(rename.disabled).toBe(true);
    await userEvent.clear(within(dialog).getByLabelText("Name"));
    await userEvent.type(within(dialog).getByLabelText("Name"), "feature");
    await userEvent.click(rename);
    expect(calls.renameBranch).toHaveBeenCalledWith("topic", "feature", undefined);
  });

  it("deletes one only once you say so, and says what is lost", async () => {
    onlyOn = 2;
    show();
    await userEvent.click(row(await open(), "Delete topic"));
    const dialog = screen.getByRole("dialog", { name: "Delete topic?" });
    expect(
      await within(dialog).findByText("2 commits are only on this branch, and are lost with it."),
    ).toBeTruthy();
    expect(calls.deleteBranch).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(calls.deleteBranch).toHaveBeenCalledWith("topic", "a".repeat(40), undefined);
  });
});

describe("The stashes", () => {
  const stash = { hash: "d".repeat(40), message: "try again", branch: "topic", date: "2026-12-01T10:00:00Z" };
  const ok = () => vi.fn(async (): Promise<SyncResult> => ({ ok: true }));

  it("stashes every change from the heading, staged ones alone too", async () => {
    const push = ok();
    Object.assign(window.openfleet.git, { stash: push });
    readSource.mockResolvedValue({
      ...CLEAN,
      changes: [{ path: "a.ts", from: null, staged: "modified", unstaged: null }],
    });
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Stash all changes" }));
    expect(push).toHaveBeenCalledWith(undefined);
    // In one heading only.
    readSource.mockResolvedValue({
      ...CLEAN,
      changes: [{ path: "a.ts", from: null, staged: "modified", unstaged: "modified" }],
    });
    act(() => void window.dispatchEvent(new Event("focus")));
    await screen.findByRole("region", { name: "Changes" });
    expect(screen.getAllByRole("button", { name: "Stash all changes" })).toHaveLength(1);
  });

  it("applies one, says why it can't, and drops one only once you say so", async () => {
    const [applyStash, dropStash] = [ok(), ok()];
    applyStash.mockResolvedValue({ ok: false, error: "a.ts is in conflict" });
    Object.assign(window.openfleet.git, { applyStash, dropStash });
    readSource.mockResolvedValue({ ...CLEAN, stashes: [stash] });
    show();
    const list = await screen.findByRole("region", { name: "Stashes" });
    expect(within(list).getByRole("listitem").textContent).toBe("try againtopic");
    await userEvent.click(within(list).getByRole("button", { name: "Apply try again" }));
    expect(applyStash).toHaveBeenCalledWith(stash.hash, undefined);
    expect((await within(list).findByRole("alert")).textContent).toBe("a.ts is in conflict");
    await userEvent.click(within(list).getByRole("button", { name: "Drop try again" }));
    expect(dropStash).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Drop this stash?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Drop" }));
    expect(dropStash).toHaveBeenCalledWith(stash.hash, undefined);
  });

  it("shows nothing while there are none", async () => {
    show();
    await screen.findByTestId("source-branch");
    expect(screen.queryByRole("region", { name: "Stashes" })).toBeNull();
  });
});

describe("The chats' worktrees", () => {
  it("shows one from its branch's menu, or says why it can't", async () => {
    const showWorktree = vi.fn(async (): Promise<SyncResult> => ({ ok: false, error: "It has no worktree now." }));
    Object.assign(window.openfleet.git, { showWorktree });
    show();
    const chats = await screen.findByRole("region", { name: "Chats' branches" });
    await userEvent.click(within(chats).getByRole("button", { name: "Actions for fix-login-3f2a" }));
    await userEvent.click(screen.getByRole("menuitem", { name: /^Show worktree/ }));
    expect(showWorktree).toHaveBeenCalledWith("fix-login-3f2a", undefined);
    expect((await within(chats).findByRole("alert")).textContent).toBe("It has no worktree now.");
  });
});

describe("The diff of a file", () => {
  const A = { path: "src/a.ts", from: null, staged: "modified", unstaged: null } as const;
  const B = { path: "src/b.ts", from: null, staged: null, unstaged: "modified" } as const;
  let read: ReturnType<typeof vi.fn<(path: string, side: Side) => Promise<FileDiff>>>;
  const changed = (...changes: Change[]) => readSource.mockResolvedValue({ ...CLEAN, changes });
  const open = async (name: RegExp) => userEvent.click(await within(side()).findByRole("button", { name }));
  const diffOf = (path: string) => screen.findByRole("region", { name: `Diff of ${path}` });

  beforeEach(() => {
    for (const each of Object.values(drawn)) each.mockReset();
    read = vi.fn(async (): Promise<FileDiff> => ({ kind: "text", before: "1", after: "2" }));
    Object.assign(window.openfleet.git, { diff: read });
    changed(A, B);
  });

  it("shows both sides, the counts and the actions, beside the list", async () => {
    show();
    await open(/^a\.ts/);
    const diff = await diffOf("src/a.ts");
    expect(read).toHaveBeenCalledWith("src/a.ts", "staged", undefined);
    expect(await within(diff).findByText("+3")).toBeTruthy();
    expect(within(diff).getByText("HEAD")).toBeTruthy();
    expect(within(diff).getByText("Staged")).toBeTruthy();
    expect(drawn.show).toHaveBeenLastCalledWith({ before: "1", after: "2", hunks: [] });
    expect(screen.queryByText("c6 work")).toBeNull();
    await userEvent.click(within(diff).getByRole("button", { name: "Inline" }));
    expect(drawn.split).toHaveBeenLastCalledWith(false);
    expect(within(diff).queryByText("HEAD")).toBeNull();
  });

  it("closes on a second click, and on Escape", async () => {
    show();
    await open(/^b\.ts/);
    expect(within(await diffOf("src/b.ts")).getByText("Working tree")).toBeTruthy();
    await open(/^b\.ts/);
    expect(await screen.findByText("Pick a file to see its changes.")).toBeTruthy();
    await open(/^b\.ts/);
    await diffOf("src/b.ts");
    await userEvent.keyboard("{Escape}");
    expect(await screen.findByText("Pick a file to see its changes.")).toBeTruthy();
  });

  it("stages one hunk, and unstages one", async () => {
    const hunks = [
      { header: "@@ -1,2 +1,3 @@", id: "one" },
      { header: "@@ -9 +10 @@", id: "two" },
    ];
    read.mockResolvedValue({ kind: "text", before: "1", after: "2", hunks });
    const stageHunk = vi.fn(async (): Promise<SyncResult> => ({ ok: true }));
    const error = "That hunk of src/a.ts has changed since. Look at it again.";
    const unstageHunk = vi.fn(async (): Promise<SyncResult> => ({ ok: false, error }));
    Object.assign(window.openfleet.git, { stageHunk, unstageHunk });
    show();
    await open(/^b\.ts/);
    const diff = await diffOf("src/b.ts");
    expect(await within(diff).findByText("@@ -9 +10 @@")).toBeTruthy();
    const reads = read.mock.calls.length;
    await userEvent.click(within(diff).getByRole("button", { name: "Stage hunk 2" }));
    expect(stageHunk).toHaveBeenCalledWith("src/b.ts", hunks[1], undefined);
    // The rest of the file is still there to stage, read again.
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(reads));
    expect(await diffOf("src/b.ts")).toBeTruthy();
    await open(/^a\.ts/);
    const staged = await diffOf("src/a.ts");
    await userEvent.click(await within(staged).findByRole("button", { name: "Unstage hunk 1" }));
    expect(unstageHunk).toHaveBeenCalledWith("src/a.ts", hunks[0], undefined);
    expect(await within(side()).findByText(error)).toBeTruthy();
  });

  it("follows a file that was staged, and closes once it is committed", async () => {
    const stage = vi.fn(async (): Promise<SyncResult> => ({ ok: true }));
    Object.assign(window.openfleet.git, { stage });
    show();
    await open(/^b\.ts/);
    changed(A, { ...B, staged: "modified", unstaged: null });
    await userEvent.click(within(await diffOf("src/b.ts")).getByRole("button", { name: "Stage" }));
    expect(stage).toHaveBeenCalledWith(["src/b.ts"], undefined);
    // Not inside the diff there is now: the staged side's takes its place.
    await screen.findByRole("button", { name: "Unstage" });
    expect(within(await diffOf("src/b.ts")).getByRole("button", { name: "Unstage" })).toBeTruthy();
    expect(read).toHaveBeenLastCalledWith("src/b.ts", "staged", undefined);
    changed();
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(await screen.findByText("Pick a file to see its changes.")).toBeTruthy();
  });

  it.each([
    [{ kind: "binary" }, "A binary file."],
    [{ kind: "large" }, "Too large to show."],
    [{ kind: "gone" }, "No changes now."],
    [{ kind: "failed", error: "This change can't be shown." }, "This change can't be shown."],
  ] as [FileDiff, string][])("says why it draws nothing: %o", async (answer, words) => {
    read.mockResolvedValue(answer);
    show();
    await open(/^b\.ts/);
    expect(await within(await diffOf("src/b.ts")).findByText(words)).toBeTruthy();
    expect(drawn.show).not.toHaveBeenCalled();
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
    ({ path, from: null, staged: null, unstaged: "modified" }) as const;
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

  it("shows the picked one alone: its branch, changes and pull requests", async () => {
    show(folder());
    await screen.findByText("frontend.ts");
    expect(screen.getByRole("textbox", { name: "Commit message" })).toBeTruthy();
    await userEvent.click(within(await list()).getByRole("button", { name: /backend/ }));
    expect(await screen.findByText("backend.ts")).toBeTruthy();
    expect(screen.queryByText("frontend.ts")).toBeNull();
    expect(screen.getByTestId("source-branch").textContent).toBe("feat/auth");
    expect(await screen.findByText("#9 Of backend")).toBeTruthy();
    await userEvent.click(button("Fetch"));
    expect(sync).toHaveBeenCalledWith("fetch", "backend");
    expect(screen.queryByRole("region", { name: "Chats' branches" })).toBeNull();
    // Its pull request opens as a chat that starts from it there.
    const pull = screen.getByRole("listitem", { name: "#9 Of backend" });
    await userEvent.click(within(pull).getByRole("button"));
    expect(openPull).toHaveBeenCalledWith("my-app", 9, "backend");
    expect(startChat).toHaveBeenCalledWith("pr-9", "backend");
  });

  it("lists the branches of the chats that changed the picked one", async () => {
    const state = folder();
    const place = (name: string, changed: boolean) => ({
      name,
      branch: "orch/login-1a2b",
      base: "main",
      changed,
      added: 1,
      removed: 0,
    });
    state.projects[0].agents = [
      agent("login-1a2b", {
        role: "lead",
        branch: "",
        repos: [place("backend", false), place("frontend", true)],
      }),
    ];
    show(state);
    const chats = await screen.findByRole("region", { name: "Chats' branches" });
    const row = within(chats).getByText("login-1a2b").closest("button");
    expect(row?.title).toContain("(orch/login-1a2b)");
    await userEvent.click(within(await list()).getByRole("button", { name: /backend/ }));
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Chats' branches" })).toBeNull(),
    );
  });

  it("shows the history of the repository a commit is asked for in, with the commit open", async () => {
    show(folder());
    await screen.findByText("frontend.ts");
    act(() => askCommit({ hash: "c4", repo: "backend" }));
    const commit = await screen.findByRole("button", { name: "c4 work" });
    await waitFor(() => expect(commit.getAttribute("aria-expanded")).toBe("true"));
    expect(graphs).toHaveBeenLastCalledWith("my-app", "backend");
  });

  it("lists them in the history with their tasks, and keeps the focus on the one picked", async () => {
    const state = folder();
    const place = { name: "backend", branch: "orch/a", base: "main", changed: true, added: 1, removed: 0 };
    state.projects[0].agents = [agent("a", { role: "lead", branch: "", repos: [place] })];
    show(state);
    await list();
    await userEvent.click(await screen.findByRole("button", { name: "History" }));
    const repos = within(await list()).getAllByRole("button");
    expect(repos.map((each) => each.textContent)).toEqual(["frontend0 tasks", "backend1 task"]);
    await userEvent.click(repos[1]);
    await waitFor(() => expect(graphs).toHaveBeenLastCalledWith("my-app", "backend"));
    expect(document.activeElement).toBe(repos[1]);
    expect(await screen.findByText("backend · each lane is a task")).toBeTruthy();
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
      expect(await within(section).findByText(`#9 Of ${name}`)).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "Fetch" })).toBeNull();
    // A file there opens in its own repository.
    const hunk = { header: "@@ -1 +1 @@", id: "one" };
    const diff = vi.fn(
      async (): Promise<FileDiff> => ({ kind: "text", before: "1", after: "2", hunks: [hunk] }),
    );
    const stageHunk = vi.fn(async (): Promise<SyncResult> => ({ ok: true }));
    Object.assign(window.openfleet.git, { diff, stageHunk });
    await userEvent.click(screen.getByRole("button", { name: "backend.ts" }));
    await screen.findByRole("region", { name: "Diff of backend.ts" });
    expect(diff).toHaveBeenCalledWith("backend.ts", "unstaged", "backend");
    await userEvent.click(await screen.findByRole("button", { name: "Stage hunk 1" }));
    expect(stageHunk).toHaveBeenCalledWith("backend.ts", hunk, "backend");
    expect(screen.getByTestId("source-branch").textContent).toBe("feat/auth");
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

  it("keeps what runs in one, and why it failed, while another shows", async () => {
    let finish!: (result: SyncResult) => void;
    sync.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    show(folder());
    const pick = async (name: string) =>
      userEvent.click(within(await list()).getByRole("button", { name: new RegExp(`^${name}`) }));
    await userEvent.click(await within(side()).findByRole("button", { name: "Push" }));
    await pick("backend");
    expect((await within(side()).findByRole("button", { name: "Push" }) as HTMLButtonElement).disabled).toBe(false);
    await pick("frontend");
    expect((await within(side()).findByRole("button", { name: "Pushing…" }) as HTMLButtonElement).disabled).toBe(true);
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
