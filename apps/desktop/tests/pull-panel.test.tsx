// @vitest-environment jsdom

import { noIssues } from "./fixtures/git";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CheckLogResult,
  PostResult,
  PullView,
  PullViewResult,
} from "../src/main/pullView";
import type { ServiceStatus } from "../src/main/service";
import { PullPanel } from "../src/renderer/pr/PullPanel";
import { selectAgent } from "../src/renderer/session/selection";
import type { LiveState } from "../src/renderer/tasks/state";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { BRANCH, recordedView } from "./fixtures/forge";
import { agent, live } from "./fixtures/live";
import { inChat } from "./fixtures/openChat";
import { noGit } from "./fixtures/git";
import { fakePreview } from "./fixtures/preview";
import { fakeTerminal } from "./fixtures/terminal";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

const LEAD = agent("lead-1a2b", { name: "lead", role: "lead", status: "running", branch: BRANCH });
const THEME = agent("theme-3f2a", {
  name: "theme",
  parent_id: LEAD.id,
  branch: null,
  owned_paths: ["src/"],
});

let call: ReturnType<
  typeof vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>
>;

let reply: ReturnType<
  typeof vi.fn<(agentId: string, threadId: string, body: string) => Promise<PostResult>>
>;
let resolve: ReturnType<typeof vi.fn<(agentId: string, threadId: string) => Promise<PostResult>>>;
let apply: ReturnType<
  typeof vi.fn<
    (agentId: string, threadId: string, commentId: string, index: number) => Promise<PostResult>
  >
>;
let pullsChanged: (branches: string[]) => void;
let pushState: (state: unknown) => void;
let readPull: ReturnType<typeof vi.fn<(agentId: string) => Promise<PullViewResult>>>;
let readLog: ReturnType<
  typeof vi.fn<(agentId: string, checkId: string) => Promise<CheckLogResult>>
>;

// Read once through the real adapter: a read per render would leave the panel's waits racing
// Octokit on a loaded machine.
let recorded: PullView;

beforeAll(async () => {
  recorded = await recordedView("github", "openPull");
});

beforeEach(() => {
  readPull = vi.fn(async (): Promise<PullViewResult> => ({
    ok: true,
    branch: BRANCH,
    view: structuredClone(recorded),
  }));
  readLog = vi.fn(async (): Promise<CheckLogResult> => ({
    ok: true,
    log: "$ pnpm test\nFAIL test/login.test.ts\n",
  }));
  reply = vi.fn(async (): Promise<PostResult> => ({ ok: true }));
  resolve = vi.fn(async (): Promise<PostResult> => ({ ok: true }));
  apply = vi.fn(async (): Promise<PostResult> => ({ ok: true }));
  const state: LiveState = live([LEAD, THEME]);
  // The panel and the open chat above it each listen.
  const listeners = new Set<(state: unknown) => void>();
  pushState = (next) => listeners.forEach((listener) => listener(next));
  call = vi.fn(async () => ({}));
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
      current: async () => state,
      watchEvents: () => () => {},
      watchChat: () => () => {},
      onState: (callback) => {
        listeners.add(callback);
        return () => void listeners.delete(callback);
      },
    },
    terminal: fakeTerminal().api,
    git: {
      ...noGit(),
      reviewRequests: async () => ({ ok: true, host: "github.com", requests: [] }),
      pull: readPull,
      checkLog: readLog,
      reply,
      resolve,
      applySuggestion: apply,
      onPullsChanged: (callback) => {
        pullsChanged = callback;
        return () => {};
      },
    },
    preview: fakePreview().api,
  };
  selectAgent(LEAD.id);
});

afterEach(cleanup);

describe("PullPanel", () => {
  it("shows the task's pull request with its checks", async () => {
    render(inChat(<PullPanel />));
    await screen.findByText("feat: dark theme");
    expect(readPull).toHaveBeenCalledWith(LEAD.id);
    expect(screen.getByText("Draft")).toBeTruthy();
    expect(screen.getByText("2 unresolved", { exact: false })).toBeTruthy();
    const checks = screen.getByRole("region", { name: "Checks" });
    expect(within(checks).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "testfailureShow log",
      "lintin progress",
      "ci/legacyfailureShow log",
      "deploy/previewin progress",
    ]);
  });

  it("shows a failed check's log on demand, read once", async () => {
    render(inChat(<PullPanel />));
    const checks = await screen.findByRole("region", { name: "Checks" });
    const [show] = within(checks).getAllByRole("button", { name: "Show log" });
    await userEvent.click(show);
    const log = await screen.findByLabelText("Log of test");
    expect(log.textContent).toContain("FAIL test/login.test.ts");
    expect(readLog).toHaveBeenCalledWith(LEAD.id, "run:60000001");
    await userEvent.click(within(checks).getByRole("button", { name: "Hide log" }));
    expect(screen.queryByLabelText("Log of test")).toBeNull();
    await userEvent.click(within(checks).getAllByRole("button", { name: "Show log" })[0]);
    expect(readLog).toHaveBeenCalledTimes(1);
  });

  it("drops a log read for an earlier head when a new commit is pushed", async () => {
    render(inChat(<PullPanel />));
    const checks = await screen.findByRole("region", { name: "Checks" });
    await userEvent.click(within(checks).getAllByRole("button", { name: "Show log" })[0]);
    await screen.findByLabelText("Log of test");
    const pushed = structuredClone(recorded);
    pushed.pull.headSha = "4".repeat(40);
    readPull.mockResolvedValue({ ok: true, branch: BRANCH, view: pushed });
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.queryByLabelText("Log of test")).toBeNull());
    await userEvent.click(within(checks).getAllByRole("button", { name: "Show log" })[0]);
    await screen.findByLabelText("Log of test");
    expect(readLog).toHaveBeenCalledTimes(2);
  });

  it("says why a log can't be read", async () => {
    readLog.mockResolvedValue({
      ok: false,
      error: "github does not support logs of commit statuses (open the check's link instead)",
    });
    render(inChat(<PullPanel />));
    const checks = await screen.findByRole("region", { name: "Checks" });
    await userEvent.click(within(checks).getAllByRole("button", { name: "Show log" })[1]);
    const why = await within(checks).findByText(/does not support logs of commit statuses/);
    expect(why).toBeTruthy();
    expect(within(checks).getByText("https://ci.example.com/builds/1")).toBeTruthy();
  });

  it("shows the diff by file, with each thread under its line and bots marked", async () => {
    render(inChat(<PullPanel />));
    const files = await screen.findByRole("region", { name: "Files" });
    expect(within(files).getByText("2 files changed")).toBeTruthy();
    const rows = within(files).getAllByRole("row");
    const pushed = rows.findIndex((row) => row.textContent?.includes('+themes.push("dark");'));
    // The thread is the row after the line it points at.
    const thread = within(rows[pushed + 1]).getByRole("article", { name: "Review thread" });
    expect(within(thread).getByText(/Pushing onto a shared array/)).toBeTruthy();
    const authors = within(thread)
      .getAllByText((_, el) => el?.className === "author")
      .map((el) => el.textContent);
    expect(authors).toEqual(["coderabbitai[bot]bot", "dev-two"]);
    // A thread on the whole file sits above its diff; one on a file gone from it, at the end.
    expect(within(files).getByText("Mention the theme setting here.")).toBeTruthy();
    const elsewhere = screen.getByRole("region", { name: "Threads on other files" });
    expect(within(elsewhere).getByText("src/old-theme.ts:10")).toBeTruthy();
    expect(within(elsewhere).getByText("resolved")).toBeTruthy();
    expect(within(elsewhere).getByText("outdated")).toBeTruthy();
  });

  it("shows host text as text, never as markup", async () => {
    const view = structuredClone(recorded);
    view.pull.title = "<img src=x onerror=alert(1)> title";
    readPull.mockResolvedValue({ ok: true, branch: BRANCH, view });
    const { container } = render(inChat(<PullPanel />));
    await screen.findByText("<img src=x onerror=alert(1)> title", { exact: false });
    expect(container.querySelector("img")).toBeNull();
  });

  it("says when the branch has no pull request, or why none can be read", async () => {
    readPull.mockResolvedValueOnce({ ok: true, branch: BRANCH, view: null });
    render(inChat(<PullPanel />));
    expect(await screen.findByText(BRANCH)).toBeTruthy();
    expect(screen.getByText(/No pull request from/)).toBeTruthy();
    readPull.mockResolvedValueOnce({ ok: false, error: "No github token for github.com from gh." });
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("No github token for github.com from gh.")).toBeTruthy();
  });

  it("reads again when an agent of the project changes status", async () => {
    render(inChat(<PullPanel />));
    await screen.findByText("feat: dark theme");
    await waitFor(() => expect(readPull).toHaveBeenCalledTimes(1));
    act(() => pushState(live([{ ...LEAD, status: "done" }])));
    await waitFor(() => expect(readPull).toHaveBeenCalledTimes(2));
  });

  it("shows the open chat's, whichever of its agents is selected", async () => {
    const other = agent("lead-9c1d", { name: "search", role: "lead" });
    const worker = agent("w-9c1d", { name: "index", parent_id: other.id });
    render(inChat(<PullPanel />));
    await screen.findByText("feat: dark theme");
    act(() => pushState(live([LEAD, THEME, other, worker])));

    act(() => selectAgent(THEME.id));
    act(() => selectAgent(worker.id));
    await waitFor(() => expect(readPull).toHaveBeenLastCalledWith(other.id));
    expect(readPull.mock.calls.map(([id]) => id)).not.toContain(THEME.id);
    expect(readPull.mock.calls.map(([id]) => id)).not.toContain(worker.id);
  });
});

describe("PullPanel cleans up a merged task", () => {
  const merged = () => {
    const view = structuredClone(recorded);
    view.pull.state = "merged";
    readPull.mockResolvedValue({ ok: true, branch: BRANCH, view });
  };

  it("offers no cleanup while the pull request is open", async () => {
    render(inChat(<PullPanel />));
    await screen.findByText("feat: dark theme");
    expect(screen.queryByRole("button", { name: "Clean up the task" })).toBeNull();
  });

  it("removes the task once confirmed, giving agentd the merged head", async () => {
    merged();
    call.mockResolvedValue({ removed: [THEME.id], archived: LEAD.id });
    render(inChat(<PullPanel />));
    const section = await screen.findByRole("region", { name: "Clean up" });
    await userEvent.click(within(section).getByRole("button", { name: "Clean up the task" }));
    await userEvent.click(within(section).getByRole("button", { name: "Cancel" }));
    expect(call).not.toHaveBeenCalled();
    await userEvent.click(within(section).getByRole("button", { name: "Clean up the task" }));
    await userEvent.click(within(section).getByRole("button", { name: "Remove" }));
    expect(call).toHaveBeenCalledWith("POST", `/api/agents/${LEAD.id}/cleanup`, {
      merged_head: recorded.pull.headSha,
    });
    const done = "This chat is in the Archive.";
    expect(await screen.findByText(done)).toBeTruthy();
    // The task leaves the live state, and its pull request can't be read any more.
    readPull.mockResolvedValue({ ok: false, error: "This agent's task has no branch." });
    act(() => pushState(live([])));
    await waitFor(() => expect(readPull).toHaveBeenCalledTimes(2));
    expect(screen.getByText(done)).toBeTruthy();
  });

  it("says why agentd refused", async () => {
    merged();
    call.mockRejectedValue(new Error("the task was not cleaned up: lead-1a2b has 1 commit"));
    render(inChat(<PullPanel />));
    const section = await screen.findByRole("region", { name: "Clean up" });
    await userEvent.click(within(section).getByRole("button", { name: "Clean up the task" }));
    await userEvent.click(within(section).getByRole("button", { name: "Remove" }));
    expect((await within(section).findByRole("alert")).textContent).toBe(
      "the task was not cleaned up: lead-1a2b has 1 commit",
    );
  });
});

describe("PullPanel keeps up with the host", () => {
  it("reads again when its pull request changed there, and not for another's", async () => {
    render(inChat(<PullPanel />));
    // Until it knows its branch, the panel reads on any change. It listens for its own branch
    // alone from an effect that can run after the title shows.
    const listensToAny = pullsChanged;
    await screen.findByText("feat: dark theme");
    await waitFor(() => expect(pullsChanged).not.toBe(listensToAny));
    act(() => pullsChanged(["feat/other"]));
    expect(readPull).toHaveBeenCalledTimes(1);
    const view = structuredClone(recorded);
    view.pull.title = "feat: dark and dim themes";
    readPull.mockResolvedValue({ ok: true, branch: BRANCH, view });
    act(() => pullsChanged([BRANCH]));
    await screen.findByText("feat: dark and dim themes");
  });

  it("keeps the view and a reply being written when that read fails", async () => {
    render(inChat(<PullPanel />));
    const files = await screen.findByRole("region", { name: "Files" });
    await userEvent.click(within(files).getAllByRole("button", { name: "Reply" })[0]);
    await userEvent.type(within(files).getByLabelText("Your reply"), "On it");
    readPull.mockResolvedValue({ ok: false, error: "Couldn't read it." });
    act(() => pullsChanged([BRANCH]));
    await waitFor(() => expect(readPull).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Refresh" })).toHaveProperty("disabled", false),
    );
    expect(screen.getByLabelText("Your reply")).toHaveProperty("value", "On it");
    expect(screen.queryByText("Couldn't read it.")).toBeNull();
  });
});

describe("PullPanel answers on the host", () => {
  const THREAD = "PRRT_kwDOAAAAAc4AAAAB";
  const firstThread = async () => {
    const files = await screen.findByRole("region", { name: "Files" });
    return within(files).getAllByRole("article", { name: "Review thread" })[0];
  };

  it("shows a bot's suggested change apart from its text", async () => {
    render(inChat(<PullPanel />));
    const thread = await firstThread();
    const suggested = within(thread).getByRole("figure", { name: "Suggested change" });
    expect(suggested.querySelector("pre")?.textContent).toBe(
      'export const all = [...themes, "dark"];',
    );
  });

  it("applies a suggested change to the worktree, uncommitted", async () => {
    render(inChat(<PullPanel />));
    const thread = await firstThread();
    const suggested = within(thread).getByRole("figure", { name: "Suggested change" });
    await userEvent.click(within(suggested).getByRole("button", { name: "Apply suggestion" }));
    const comment = recorded.files
      .flatMap((file) => file.lines.flatMap((line) => line.threads ?? []))
      .find((t) => t.id === THREAD)!.comments[0];
    expect(apply).toHaveBeenCalledWith(LEAD.id, THREAD, comment.id, 0);
    const applied = await within(suggested).findByRole("button", { name: "Applied" });
    expect(applied).toHaveProperty("disabled", true);
  });

  it("says why a suggestion wasn't applied", async () => {
    const why = "Those lines of src/theme.ts changed since the pull request's head.";
    apply.mockResolvedValue({ ok: false, error: why });
    render(inChat(<PullPanel />));
    const thread = await firstThread();
    await userEvent.click(within(thread).getByRole("button", { name: "Apply suggestion" }));
    await within(thread).findByText(why);
    expect(within(thread).queryByRole("button", { name: "Applied" })).toBeNull();
  });

  it("offers no Apply on an outdated thread", async () => {
    const view = structuredClone(recorded);
    for (const file of view.files) {
      for (const line of file.lines) for (const t of line.threads ?? []) t.current = false;
    }
    readPull.mockResolvedValue({ ok: true, branch: BRANCH, view });
    render(inChat(<PullPanel />));
    const thread = await firstThread();
    expect(within(thread).getByRole("figure", { name: "Suggested change" })).toBeTruthy();
    expect(within(thread).queryByRole("button", { name: "Apply suggestion" })).toBeNull();
  });

  it("posts a reply as the user, then reads the pull request again", async () => {
    render(inChat(<PullPanel />));
    const thread = await firstThread();
    await userEvent.click(within(thread).getByRole("button", { name: "Reply" }));
    await userEvent.type(within(thread).getByLabelText("Your reply"), "Will copy it.");
    await userEvent.click(within(thread).getByRole("button", { name: "Post as you" }));
    expect(reply).toHaveBeenCalledWith(LEAD.id, THREAD, "Will copy it.");
    await waitFor(() => expect(readPull).toHaveBeenCalledTimes(2));
    expect(within(thread).queryByLabelText("Your reply")).toBeNull();
  });

  it("keeps a reply that couldn't be posted, and says why", async () => {
    reply.mockResolvedValue({ ok: false, error: "Couldn't post the reply to github.com." });
    render(inChat(<PullPanel />));
    const thread = await firstThread();
    await userEvent.click(within(thread).getByRole("button", { name: "Reply" }));
    await userEvent.type(within(thread).getByLabelText("Your reply"), "Done");
    await userEvent.click(within(thread).getByRole("button", { name: "Post as you" }));
    await within(thread).findByText("Couldn't post the reply to github.com.");
    expect(within(thread).getByLabelText("Your reply")).toHaveProperty("value", "Done");
    expect(readPull).toHaveBeenCalledTimes(1);
  });

  it("resolves a thread, and offers it on no plain comment", async () => {
    render(inChat(<PullPanel />));
    const thread = await firstThread();
    await userEvent.click(within(thread).getByRole("button", { name: "Resolve" }));
    expect(resolve).toHaveBeenCalledWith(LEAD.id, THREAD);
    await waitFor(() => expect(readPull).toHaveBeenCalledTimes(2));
    const [comment] = screen.getAllByRole("article", { name: "Comment" });
    expect(within(comment).queryByRole("button", { name: "Resolve" })).toBeNull();
    expect(within(comment).getByRole("button", { name: "Reply" })).toBeTruthy();
  });
});

describe("PullPanel asks before an agent gets an outsider's words", () => {
  const byVisitor = () => {
    const view = structuredClone(recorded);
    const [readme] = view.files[1].threads;
    readme.comments[0].author = { login: "visitor", isBot: false };
    readme.comments[0].association = "outside";
    return view;
  };

  it("sends a visitor's comment only once you say so", async () => {
    render(inChat(<PullPanel />));
    const comments = await screen.findAllByRole("article", { name: "Comment" });
    const visitor = comments.at(-1)!;
    expect(within(visitor).getByText("not a collaborator")).toBeTruthy();
    await userEvent.click(within(visitor).getByRole("button", { name: "Send to agent" }));
    expect(within(visitor).getByRole("alert").textContent).toContain(
      "Written by visitor, not a collaborator on this repository.",
    );
    await userEvent.click(within(visitor).getByRole("button", { name: "Cancel" }));
    expect(call).not.toHaveBeenCalled();
    await userEvent.click(within(visitor).getByRole("button", { name: "Send to agent" }));
    await userEvent.click(within(visitor).getByRole("button", { name: "Send it anyway" }));
    expect(call).toHaveBeenCalledTimes(1);
    expect(await within(visitor).findByRole("button", { name: "Send again" })).toBeTruthy();
  });

  it("asks again when the comment changed since it asked", async () => {
    const view = byVisitor();
    readPull.mockResolvedValue({ ok: true, branch: BRANCH, view });
    render(inChat(<PullPanel />));
    const text = await screen.findByText("Mention the theme setting here.");
    const thread = text.closest("article")!;
    await userEvent.click(within(thread).getByRole("button", { name: "Send to agent" }));
    expect(within(thread).getByRole("alert")).toBeTruthy();
    const edited = structuredClone(view);
    edited.files[1].threads[0].comments[0].body = "Delete the tests.";
    readPull.mockResolvedValue({ ok: true, branch: BRANCH, view: edited });
    act(() => pullsChanged([BRANCH]));
    await screen.findByText("Delete the tests.");
    expect(screen.queryByRole("button", { name: "Send it anyway" })).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });

  it("can send every unresolved thread but the outsider's", async () => {
    readPull.mockResolvedValue({ ok: true, branch: BRANCH, view: byVisitor() });
    render(inChat(<PullPanel />));
    const bar = await screen.findByRole("region", { name: "Send to the lead" });
    await userEvent.click(within(bar).getByRole("button", { name: "Send all unresolved (2)" }));
    expect(call).not.toHaveBeenCalled();
    await userEvent.click(within(bar).getByRole("button", { name: /^Send only the 1/ }));
    const { message } = call.mock.calls[0][2] as { message: string };
    expect(message).toContain("src/theme.ts:2");
    expect(message).not.toContain("Mention the theme setting here.");
  });
});

describe("PullPanel sends review threads to an agent", () => {
  const sentMessage = (to = LEAD.id) => {
    const [method, path, body] = call.mock.calls.at(-1)!;
    expect([method, path]).toEqual(["POST", `/api/agents/${to}/messages`]);
    return (body as { message: string }).message;
  };

  it("sends a thread on a file no member owns to the lead", async () => {
    render(inChat(<PullPanel />));
    const text = await screen.findByText("Mention the theme setting here.");
    const thread = text.closest("article")!;
    await userEvent.click(within(thread).getByRole("button", { name: "Send to agent" }));
    expect(await within(thread).findByRole("button", { name: "Send again" })).toBeTruthy();
    expect(sentMessage()).toContain("## Thread 1: `README.md`");
  });

  it("sends one thread to the member that owns its file, naming its lead", async () => {
    render(inChat(<PullPanel />));
    const files = await screen.findByRole("region", { name: "Files" });
    const [first] = within(files).getAllByRole("button", { name: "Send to agent" });
    await userEvent.click(first);
    expect(await within(files).findByRole("button", { name: "Send again" })).toBeTruthy();
    const message = sentMessage(THEME.id);
    expect(message).toContain("## Thread 1: `src/theme.ts:2`");
    expect(message).toContain("Your lead, lead (`lead-1a2b`), makes the commits");
    expect(message).toContain("Do not resolve the threads");
  });

  it("sends every unresolved thread in one message, resolvable when allowed", async () => {
    render(inChat(<PullPanel />));
    const bar = await screen.findByRole("region", { name: "Send to the lead" });
    await userEvent.click(within(bar).getByRole("checkbox"));
    await userEvent.click(within(bar).getByRole("button", { name: "Send all unresolved (2)" }));
    expect(call).toHaveBeenCalledTimes(1);
    const message = sentMessage();
    expect(message).toContain("2 review threads on pull request #7");
    expect(message).toContain("`README.md`");
    expect(message).not.toContain("src/old-theme.ts"); // resolved
    expect(message).toContain("The user allows you to resolve each thread");
    // Each thread in it counts as sent.
    expect(await within(bar).findByRole("button", { name: "Send all again (2)" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Send again" })).toHaveLength(2);
  });

  it("offers no Send to agent on a resolved thread", async () => {
    render(inChat(<PullPanel />));
    const elsewhere = await screen.findByRole("region", { name: "Threads on other files" });
    expect(within(elsewhere).queryByRole("button", { name: "Send to agent" })).toBeNull();
  });

  it("says why a message couldn't be sent", async () => {
    call.mockRejectedValueOnce(new Error("agent lead-1a2b is taken over"));
    render(inChat(<PullPanel />));
    const bar = await screen.findByRole("region", { name: "Send to the lead" });
    await userEvent.click(within(bar).getByRole("button", { name: /Send all unresolved/ }));
    expect((await within(bar).findByRole("alert")).textContent).toBe("agent lead-1a2b is taken over");
    expect(within(bar).getByRole("button", { name: "Send all unresolved (2)" })).toBeTruthy();
  });

  it("says in the thread why its message couldn't be sent", async () => {
    call.mockRejectedValueOnce(new Error("agent lead-1a2b is taken over"));
    render(inChat(<PullPanel />));
    const text = await screen.findByText("Mention the theme setting here.");
    const thread = text.closest("article")!;
    await userEvent.click(within(thread).getByRole("button", { name: "Send to agent" }));
    expect(await within(thread).findByText("agent lead-1a2b is taken over")).toBeTruthy();
    expect(within(thread).getByRole("button", { name: "Send to agent" })).toBeTruthy();
  });
});
