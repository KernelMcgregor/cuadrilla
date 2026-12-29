// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CommitDetails } from "../src/main/commit";
import type { GitGraph } from "../src/main/git";
import type { ServiceStatus } from "../src/main/service";
import { askCommit } from "../src/renderer/graph/asked";
import { GraphPanel } from "../src/renderer/graph/GraphPanel";
import type { TabId } from "../src/renderer/layout/model";
import { RevealContext } from "../src/renderer/layout/reveal";
import { onSelectAgent } from "../src/renderer/session/selection";
import type { LiveState } from "../src/renderer/tasks/state";
import { useLiveState } from "../src/renderer/tasks/useLiveState";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { graph } from "./fixtures/graph";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { fakeTerminal } from "./fixtures/terminal";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";

// Monaco draws nothing in jsdom.
const shown = vi.hoisted(() => vi.fn());
vi.mock("../src/renderer/source/monaco", () => ({
  createDiff: () => ({ show: (texts: object) => (shown(texts), []), split() {}, dark() {}, dispose() {} }),
}));

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

let pushState: (state: unknown) => void;
let current: LiveState | null;
let readGraph: ReturnType<typeof vi.fn<(project: string) => Promise<GitGraph>>>;
let reveal: ReturnType<typeof vi.fn<(id: TabId) => void>>;

beforeEach(() => {
  current = null;
  readGraph = vi.fn(async () => graph());
  reveal = vi.fn<(id: TabId) => void>();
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
      call: async () => ({}),
      current: async () => current,
      watchEvents: () => () => {},
      watchChat: () => () => {},
      onState: (callback) => {
        pushState = callback;
        return () => {};
      },
    },
    terminal: fakeTerminal().api,
    git: { ...noGit(), graph: readGraph },
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

const LEAD = agent("lead-1a2b", {
  name: "fix-login",
  role: "lead",
  status: "running",
  branch: "orch/lead-1a2b",
});

/** The panel as Source control shows it, with the live state. */
function Panel() {
  return <GraphPanel state={useLiveState().state} look="split" onLook={() => {}} />;
}

function show(state: LiveState) {
  current = state;
  return render(
    <RevealContext.Provider value={reveal}>
      <Panel />
    </RevealContext.Provider>,
  );
}

const rows = () => within(screen.getByRole("list", { name: "Commits" })).getAllByRole("listitem");
const row = (hash: string) => rows().find((each) => each.dataset.commit === hash)!;
const text = (hash: string, part: string) => row(hash).querySelector(`.${part}`)?.textContent;

describe("GraphPanel", () => {
  it("says that it reads until it has", async () => {
    render(<GraphPanel state={null} look="split" onLook={() => {}} />);
    expect(screen.getByRole("heading", { name: "Branches" })).toBeTruthy();
    expect(screen.getByText("Reading the branches…")).toBeTruthy();
  });

  it("draws a row for each commit: message, branch, author and age", async () => {
    show(live([]));
    await screen.findByText("c6 work");
    expect(readGraph).toHaveBeenCalledWith("my-app", undefined);
    expect(screen.getByText("main and every chat’s branch, newest first")).toBeTruthy();
    expect(rows()).toHaveLength(9);
    expect([text("c4", "message"), text("c4", "on"), text("c4", "author")]).toEqual([
      "c4 work",
      "fix/typo",
      "DDev",
    ]);
    expect(row("c4").querySelector("time")?.getAttribute("datetime")).toBe("2026-01-01T12:00:00Z");
    // The branch's name and its lane have one colour.
    expect(row("c4").querySelector(".on")?.getAttribute("data-lane")).toBe(
      row("c4").querySelector("circle")?.getAttribute("data-lane"),
    );
    expect(row("c6").querySelector("circle")?.getAttribute("data-lane")).toBe("0");
  });

  it("opens the chat of a branch, which Tab stops at once", async () => {
    const worker = agent("worker-3c4d", { parent_id: "lead-1a2b", branch: "orch/lead-1a2b" });
    readGraph.mockResolvedValue(
      graph({ commits: graph().commits.map((c) => ({ ...c, branch: "orch/lead-1a2b" })) }),
    );
    show(live([worker, LEAD]));
    const selected: string[] = [];
    const stop = onSelectAgent((id) => selected.push(id));
    const buttons = await screen.findAllByRole("button", { name: "fix-login" });
    expect(buttons[0].title).toContain("(orch/lead-1a2b)");
    expect(buttons.filter((button) => button.tabIndex === 0)).toHaveLength(1);
    await userEvent.click(buttons[1]);
    expect(selected).toEqual(["lead-1a2b"]);
    expect(reveal).toHaveBeenCalledWith("chat");
    stop();
  });

  it("opens it from a commit only its remote branch has too", async () => {
    const [first, ...others] = graph().commits;
    readGraph.mockResolvedValue(
      graph({
        commits: [{ ...first, branch: "origin/lead" }, ...others],
        branches: graph().branches.map((branch) =>
          branch.name === "orch/lead-1a2b" ? { ...branch, upstream: "origin/lead" } : branch,
        ),
      }),
    );
    show(live([LEAD]));
    expect(await screen.findByTitle("Open fix-login (origin/lead)")).toBeTruthy();
  });

  it("says who made a commit: you, someone else, or nobody known on a chat's branch", async () => {
    readGraph.mockResolvedValue(
      graph({ commits: graph().commits.map((c) => ({ ...c, yours: c.hash !== "c4" })) }),
    );
    show(live([LEAD]));
    await screen.findByText("c6 work");
    await waitFor(() => expect(text("l1", "author")).not.toBe(""));
    expect([text("c6", "author"), text("l1", "author"), text("c4", "author")]).toEqual([
      "YYou",
      "Not known",
      "DDev",
    ]);
  });

  it("has a chip for a tag and for another branch on a commit, and counts the rest", async () => {
    const [first, ...others] = graph().commits;
    readGraph.mockResolvedValue(
      graph({
        commits: [
          {
            ...first,
            refs: [
              { name: first.branch, kind: "branch" },
              { name: "v1", kind: "tag" },
              { name: `origin/${first.branch}`, kind: "remote" },
              { name: "v1.0", kind: "tag" },
            ],
          },
          ...others,
        ],
      }),
    );
    show(live([]));
    await screen.findByText("c6 work");
    const chips = [...row("l1").querySelectorAll(".ref")];
    expect(chips.map((chip) => chip.textContent)).toEqual(["origin/orch/lead-1a2b", "+2"]);
    expect(chips[1].getAttribute("title")).toBe("v1, v1.0");
    expect(row("t2").querySelector(".ref")).toBeNull();
  });

  it("marks what is to pull", async () => {
    readGraph.mockResolvedValue(
      graph({ commits: graph().commits.map((c, i) => ({ ...c, sync: i === 3 ? "incoming" : null })) }),
    );
    show(live([]));
    await screen.findByText("c6 work");
    expect(row("c6").querySelector("circle")?.getAttribute("data-sync")).toBe("incoming");
  });

  it("narrows to one branch, and back to all when it is gone", async () => {
    show(live([]));
    await userEvent.click(await screen.findByRole("button", { name: /All branches/ }));
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "fix/typo" }));
    expect(rows().map((each) => each.dataset.commit)).toEqual(["c4", "c3", "c2", "c1"]);
    expect(screen.getByText("fix/typo, newest first")).toBeTruthy();
    readGraph.mockResolvedValue(
      graph({ branches: graph().branches.filter(({ name }) => name !== "fix/typo") }),
    );
    act(() => void window.dispatchEvent(new Event("focus")));
    await screen.findByRole("button", { name: /All branches/ });
    expect(rows()).toHaveLength(9);
  });

  it("says when the log was cut short", async () => {
    readGraph.mockResolvedValue(graph({ truncated: true }));
    show(live([]));
    expect(await screen.findByText("Older commits than the last 9 are not shown.")).toBeTruthy();
  });

  it("says that there are no commits yet, with nothing to narrow", async () => {
    readGraph.mockResolvedValue(graph({ commits: [], branches: [] }));
    show(live([]));
    expect(await screen.findByText("No commits yet.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says that the graph can't be read", async () => {
    readGraph.mockRejectedValue(new Error("git log failed"));
    show(live([]));
    expect((await screen.findByRole("alert")).textContent).toBe("The branches can’t be read.");
  });

  it("reads the graph again when an agent's status changes, not on every state", async () => {
    show(live([LEAD]));
    await screen.findByText("c6 work");
    expect(readGraph).toHaveBeenCalledTimes(1);
    act(() => pushState(live([LEAD])));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(readGraph).toHaveBeenCalledTimes(1);
    act(() => pushState(live([{ ...LEAD, status: "done" }])));
    await waitFor(() => expect(readGraph).toHaveBeenCalledTimes(2));
  });

  it("keeps the last graph when reading it again fails", async () => {
    show(live([LEAD]));
    await screen.findByText("c6 work");
    readGraph.mockRejectedValue(new Error("git log failed"));
    act(() => pushState(live([{ ...LEAD, status: "done" }])));
    expect((await screen.findByRole("alert")).textContent).toBe("The branches can’t be read again.");
    expect(screen.getByText("c6 work")).toBeTruthy();
  });
});

describe("A commit of the graph", () => {
  const FILE = { path: "src/a.ts", from: null, kind: "modified", added: 3, removed: 1 } as const;
  const DETAILS: CommitDetails = {
    hash: "c6",
    parent: "c5c5c5c5c5",
    message: "c6 work\n\nWhy it was **done**.\n\n- One reason",
    files: [FILE, { path: "logo.png", from: null, kind: "added", added: null, removed: null }],
  };
  let read: ReturnType<typeof vi.fn<(hash: string, repo?: string) => Promise<CommitDetails | null>>>;
  const commitDiff = vi.fn(async () => ({ kind: "text", before: "1", after: "2" }) as const);
  const opener = (hash: string) => screen.getByRole("button", { name: `${hash} work` });
  const open = async (hash: string) => {
    await screen.findByRole("button", { name: "c6 work" });
    await userEvent.click(opener(hash));
  };
  const file = () => screen.findByRole("button", { name: /^a\.ts/ });

  beforeEach(() => {
    read = vi.fn(async () => DETAILS);
    Object.assign(window.openfleet.git, { commitDetails: read, commitDiff });
  });

  it("opens under its row with its message, facts and files, and closes on a second click", async () => {
    readGraph.mockResolvedValue(
      graph({ commits: graph().commits.map((c) => ({ ...c, sync: c.hash === "c6" ? "outgoing" : null })) }),
    );
    show(live([]));
    await open("c6");
    expect(opener("c6").getAttribute("aria-expanded")).toBe("true");
    // The body is drawn as Markdown, and only here: the row has the subject.
    expect((await within(row("c6")).findByText("done")).tagName).toBe("STRONG");
    expect(within(row("c6")).getByText("One reason").tagName).toBe("LI");
    expect(opener("c6").textContent).toBe("c6 work");
    expect(within(row("c6")).getByText("To push")).toBeTruthy();
    const files = within(screen.getByRole("list", { name: "Files changed" })).getAllByRole("listitem");
    expect(files.map((each) => each.textContent)).toEqual(["a.tssrc+3 −1M", "logo.pngA"]);
    await userEvent.click(opener("c6"));
    expect(screen.queryByRole("list", { name: "Files changed" })).toBeNull();
    // It never changes, so it is not read again.
    await userEvent.click(opener("c6"));
    expect(await file()).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("says what the host does of the branch it is the tip of, and of no other", async () => {
    const pull = {
      branch: "typo",
      number: 7,
      title: "Fix a typo",
      url: "https://github.com/my-org/my-app/pull/7",
      draft: false,
      checks: "passed",
      unresolved: 0,
      review: "approved",
    } as const;
    Object.assign(window.openfleet.git, {
      pulls: async () => ({ ok: true, host: "github.com", pulls: [pull] }),
      branchChecks: async () => ({ main: "none" }),
    });
    readGraph.mockResolvedValue(
      graph({
        branches: graph().branches.map((branch) =>
          branch.name === "fix/typo" ? { ...branch, upstream: "origin/typo" } : branch,
        ),
      }),
    );
    show(live([]));
    await open("c4");
    // Pushed under another name than its own.
    expect((await screen.findByText("#7")).closest("p")?.textContent).toBe(
      "fix/typo#7approvedchecks passed",
    );
    await open("c6");
    expect((await screen.findByText("No CI")).closest("p")?.textContent).toBe("mainNo CI");
    await open("c5");
    await file();
    expect(screen.queryByText("No CI")).toBeNull();
  });

  it("moves with the arrows, opens with Enter and closes with Escape", async () => {
    show(live([]));
    await screen.findByText("c6 work");
    const stops = () => rows().filter((each) => within(each).getByRole("button").tabIndex === 0);
    expect(stops().map((each) => each.dataset.commit)).toEqual(["c6"]);
    act(() => opener("c6").focus());
    await userEvent.keyboard("{ArrowUp}{ArrowDown}");
    const second = rows()[1].dataset.commit!;
    expect(document.activeElement).toBe(opener(second));
    expect(stops().map((each) => each.dataset.commit)).toEqual([second]);
    await userEvent.keyboard("{Enter}");
    expect(read).toHaveBeenCalledWith(second, undefined);
    (await file()).focus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("list", { name: "Files changed" })).toBeNull();
    expect(document.activeElement).toBe(opener(second));
  });

  it("shows a file's diff in place of the graph, and goes back to that file", async () => {
    show(live([]));
    await open("c6");
    await userEvent.click(await file());
    const diff = await screen.findByRole("region", { name: "Diff of src/a.ts" });
    expect(commitDiff).toHaveBeenCalledWith("c6", "src/a.ts", undefined);
    await waitFor(() => expect(shown).toHaveBeenCalled());
    expect(within(diff).getByText("c5c5c5c")).toBeTruthy();
    expect(within(diff).queryByRole("button", { name: /Stage/ })).toBeNull();
    expect(screen.queryByRole("list", { name: "Commits" })).toBeNull();
    // The focus is in the diff's bar, so that Escape is heard.
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(await file());
    await userEvent.click(await file());
    await userEvent.click(await screen.findByRole("button", { name: "Back to the commit" }));
    expect(document.activeElement).toBe(await file());
  });

  it("says that it reads, that it can't, and that nothing changed", async () => {
    let answer!: (details: CommitDetails | null) => void;
    read.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    show(live([]));
    await open("c6");
    expect(screen.getByText("Reading the commit…")).toBeTruthy();
    await act(async () => answer(null));
    expect(screen.getByRole("alert").textContent).toBe("This commit can’t be read.");
    await open("c5");
    await act(async () => answer({ ...DETAILS, files: [] }));
    expect(screen.getByText("No files changed.")).toBeTruthy();
  });
});

describe("a commit another view asks for", () => {
  afterEach(() => act(() => askCommit(null)));

  it("opens, short hash or whole, with every branch shown", async () => {
    askCommit({ hash: "C4" });
    show(live([]));
    await waitFor(() => expect(row("c4").dataset.open).toBe("true"));
    expect(document.activeElement).toBe(within(row("c4")).getByRole("button", { name: "c4 work" }));
    act(() => askCommit({ hash: "l1" }));
    await waitFor(() => expect(row("l1").dataset.open).toBe("true"));
    expect(row("c4").dataset.open).toBe("false");
  });

  it("opens once: the graph shown again has none open", async () => {
    askCommit({ hash: "c4" });
    const { unmount } = show(live([]));
    await waitFor(() => expect(row("c4").dataset.open).toBe("true"));
    unmount();
    show(live([]));
    await screen.findByText("c4 work");
    expect(row("c4").dataset.open).toBe("false");
  });

  it("says so when the graph has no such commit, until you open another", async () => {
    askCommit({ hash: "fffffff0000" });
    show(live([]));
    expect((await screen.findByRole("alert")).textContent).toBe("Commit fffffff isn’t in this graph.");
    await userEvent.click(screen.getByRole("button", { name: "c6 work" }));
    expect(screen.queryByText(/isn’t in this graph/)).toBeNull();
  });
});
