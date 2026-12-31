// @vitest-environment jsdom
// Moving work between branches (#783): the menu of a branch and of a commit, the dialog that says what
// will happen, and a commit dragged onto a branch.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GitGraph } from "../src/main/git";
import { GraphPanel } from "../src/renderer/graph/GraphPanel";
import { ShowConflictsContext } from "../src/renderer/layout/reveal";
import type { Planned } from "../src/renderer/move/move";
import type { Place } from "../src/renderer/source/runs";
import { useLiveState } from "../src/renderer/tasks/useLiveState";
import { fakeDiagram } from "./fixtures/diagram";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { graph } from "./fixtures/graph";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";
import { fakeTerminal } from "./fixtures/terminal";

vi.mock("../src/renderer/source/monaco", () => ({
  createDiff: () => ({ show: () => [], split() {}, dark() {}, dispose() {} }),
}));

const CHAT = "orch/lead-1a2b";
const LEAD = agent("lead-1a2b", { name: "fix-login", title: "Fix the login", role: "lead", branch: CHAT });
const PATH = "/api/projects/my-app";
const TARGETS = [
  { name: "main", is: "work", chat: null, title: null },
  { name: "fix/typo", is: null, chat: null, title: null },
  { name: "task/m5-git", is: null, chat: null, title: null },
  { name: CHAT, is: "chat", chat: "lead-1a2b", title: "Fix the login" },
];

const PLANNED: Planned = {
  name: null,
  tip: "a".repeat(40),
  head: "b".repeat(40),
  commits: [
    { commit: "1".repeat(40), subject: "First" },
    { commit: "2".repeat(40), subject: "Second" },
  ],
  count: 2,
  merges: 0,
  files: [],
  where: "branch",
  title: null,
  pushed: false,
  lands: null,
  ahead: false,
  blocked: null,
};

let planned: Partial<Planned>;
let moved: unknown;
let post: ReturnType<typeof vi.fn<(path: string, body: unknown) => void>>;
let conflicts: ReturnType<typeof vi.fn<(place: Place) => void>>;
let readGraph: () => Promise<GitGraph>;

beforeEach(() => {
  planned = {};
  moved = { moved: [{ name: null, files: [], chat: null }] };
  post = vi.fn();
  conflicts = vi.fn<(place: Place) => void>();
  readGraph = async () => graph();
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    forge: noForge(),
    dictation: fakeDictation().api,
    diagram: fakeDiagram(),
    issues: noIssues(),
    service: {
      status: async () => ({ state: "running", port: 8790, version: "0.1.0", owned: true, pid: 42, error: null }),
      onStatus: () => () => {},
    },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      call: async (method, path, body) => {
        if (path === `${PATH}/branches`) return { repos: [{ name: null, branches: TARGETS }] };
        if (method !== "POST") return {};
        post(path, body);
        if (path === `${PATH}/move/plan`) {
          const { source, target, action } = body as { source: string; target: string; action: string };
          return { changes: action === "rebase" ? source : target, repos: [{ ...PLANNED, ...planned }] };
        }
        if (moved instanceof Error) throw moved;
        return moved;
      },
      current: async () => live([LEAD]),
      watchEvents: () => () => {},
      watchChat: () => () => {},
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: { ...noGit(), graph: () => readGraph() },
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

function Panel() {
  return <GraphPanel state={useLiveState().state} look="split" onLook={() => {}} />;
}

async function show() {
  render(
    <ShowConflictsContext.Provider value={conflicts}>
      <Panel />
    </ShowConflictsContext.Provider>,
  );
  await screen.findByText("c6 work");
  await screen.findByRole("button", { name: `Actions for ${CHAT}` });
}

const branches = () => within(screen.getByRole("region", { name: "Branches" }));
const names = (menu: HTMLElement) =>
  within(menu).getAllByRole("menuitem").map((item) => item.textContent);

async function choose(branch: string, item: RegExp, target: string) {
  await userEvent.click(branches().getByRole("button", { name: `Actions for ${branch}` }));
  await userEvent.click(screen.getByRole("menuitem", { name: item }));
  await userEvent.click(within(screen.getByRole("menu", { name: item })).getByRole("menuitem", { name: new RegExp(`^${target}`) }));
  return screen.findByRole("dialog");
}

describe("a branch's menu", () => {
  it("offers every other branch, each with what it is, and Land for a chat's", async () => {
    await show();
    fireEvent.contextMenu(branches().getByTitle(`${CHAT}: Fix the login`), { clientX: 40, clientY: 90 });
    const menu = screen.getByRole("menu", { name: `Actions for ${CHAT}` });
    expect(menu.textContent).toContain(`The branch of Fix the login${CHAT}`);
    expect(names(menu)).toEqual(["Merge into…", "Rebase onto…", expect.stringMatching(/^Cherry-pick \d+ commits? onto…$/), "Land ▾"]);
    await userEvent.hover(within(menu).getByRole("menuitem", { name: "Merge into…" }));
    expect(names(screen.getByRole("menu", { name: "Merge into…" }))).toEqual([
      "mainwork branch",
      "fix/typo",
      "task/m5-git",
    ]);
  });

  it("is all there with the keyboard, and gives the focus back", async () => {
    await show();
    const opener = branches().getByRole("button", { name: "Actions for fix/typo" });
    opener.focus();
    await userEvent.keyboard("{Enter}{ArrowDown}{ArrowRight}");
    expect(document.activeElement?.textContent).toBe("mainwork branch");
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("task/m5-git");
    await userEvent.keyboard("{ArrowLeft}");
    expect(document.activeElement?.textContent).toBe("Rebase onto…");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

describe("the dialog", () => {
  it("says what it does before it does it, for what was seen", async () => {
    planned = { where: "chat", title: "Fix the login", pushed: true, lands: "main" };
    await show();
    const dialog = await choose(CHAT, /^Rebase onto/, "fix/typo");
    expect(within(dialog).getByRole("heading", { name: "Rebase lead-1a2b onto fix/typo" })).toBeTruthy();
    await within(dialog).findByText("Second");
    expect(dialog.textContent).toContain("2 commits are made again on top of fix/typo.");
    expect(dialog.textContent).toContain("The files in the worktree of “Fix the login” follow.");
    expect(dialog.textContent).toContain(`a plain push of ${CHAT} is refused there`);
    expect(dialog.textContent).toContain("The chat still lands in main");
    const ask = { action: "rebase", source: CHAT, target: "fix/typo" };
    expect(post.mock.calls).toEqual([[`${PATH}/move/plan`, ask]]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Rebase" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const { name, tip, head } = PLANNED;
    expect(post).toHaveBeenLastCalledWith(`${PATH}/move`, { ...ask, repos: [{ name, tip, head }] });
    expect(conflicts).not.toHaveBeenCalled();
  });

  it("names the files that conflict, and goes on in Conflicts", async () => {
    planned = { files: ["src/login.ts"], where: "switch" };
    moved = { moved: [{ name: null, files: ["src/login.ts"], chat: null }] };
    await show();
    const dialog = await choose("fix/typo", /^Merge into/, "main");
    const files = await within(dialog).findByRole("list", { name: "Files that conflict" });
    expect(files.textContent).toBe("src/login.ts");
    expect(dialog.textContent).toContain("Your checkout goes to main to resolve the conflicts.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Merge and resolve" }));
    await waitFor(() => expect(conflicts).toHaveBeenCalledWith({ repo: undefined, chat: undefined }));
  });

  it("says why it can't be done, and why it failed", async () => {
    planned = { blocked: "worker is working on `main`: wait until it is done, or stop it" };
    await show();
    let dialog = await choose("fix/typo", /^Merge into/, "main");
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Worker is working on main: wait until it is done, or stop it.",
    );
    expect(within(dialog).getByRole("button", { name: "Merge" })).toHaveProperty("disabled", true);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    planned = {};
    moved = new Error("`main` has moved since you looked: look again");
    dialog = await choose("fix/typo", /^Merge into/, "main");
    await within(dialog).findByText("Second");
    await userEvent.click(within(dialog).getByRole("button", { name: "Merge" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("main has moved since you looked");
  });

  it("picks the commits you leave ticked", async () => {
    await show();
    const dialog = await choose(CHAT, /^Cherry-pick/, "main");
    await userEvent.click(await within(dialog).findByRole("checkbox", { name: /First/ }));
    const ask = { action: "cherry-pick", source: CHAT, target: "main", commits: ["2".repeat(40)] };
    await waitFor(() => expect(post).toHaveBeenLastCalledWith(`${PATH}/move/plan`, ask));
    const go = within(dialog).getByRole("button", { name: "Cherry-pick" });
    await waitFor(() => expect(go).toHaveProperty("disabled", false));
    await userEvent.click(within(dialog).getByRole("checkbox", { name: /Second/ }));
    expect(go).toHaveProperty("disabled", true);
    await userEvent.click(within(dialog).getByRole("checkbox", { name: /Second/ }));
    await waitFor(() => expect(go).toHaveProperty("disabled", false));
    await userEvent.click(go);
    await waitFor(() => expect(post).toHaveBeenLastCalledWith(`${PATH}/move`, expect.objectContaining(ask)));
  });
});

describe("a commit", () => {
  const rowOf = (hash: string) => document.querySelector<HTMLElement>(`[data-commit="${hash}"]`)!;
  const over = (target: Element | null) => {
    document.elementFromPoint = () => target;
  };
  const drag = (hash: string, target: Element | null) => {
    over(target);
    fireEvent.pointerDown(rowOf(hash), { button: 0, clientX: 500, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 300, clientY: 200 });
  };

  it("is dropped on a branch to be picked there, and says so on the way", async () => {
    await show();
    drag("l1", branches().getByTitle("main").parentElement);
    expect(screen.getByText(/^Drop to/).textContent).toBe("Drop to cherry-pick onto main");
    fireEvent.pointerUp(window);
    expect(await screen.findByRole("heading", { name: "Cherry-pick 1 commit onto main" })).toBeTruthy();
    expect(post).toHaveBeenCalledWith(`${PATH}/move/plan`, {
      action: "cherry-pick",
      source: null,
      target: "main",
      commits: ["l1"],
    });
  });

  it("is not dropped on a branch that has it, nor after Escape", async () => {
    await show();
    drag("l1", branches().getByTitle(`${CHAT}: Fix the login`).parentElement);
    expect(screen.queryByText(/^Drop to/)).toBeNull();
    fireEvent.pointerUp(window);
    drag("l1", rowOf("c6"));
    expect(screen.getByText(/^Drop to/).textContent).toContain("onto main");
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    fireEvent.pointerUp(window);
    expect(post).not.toHaveBeenCalled();
  });

  it("has the same in its menu, without the branches that have it", async () => {
    await show();
    fireEvent.contextMenu(rowOf("l1"), { clientX: 500, clientY: 100 });
    await userEvent.click(screen.getByRole("menuitem", { name: "Cherry-pick onto…" }));
    const targets = names(screen.getByRole("menu", { name: "Cherry-pick onto…" }));
    expect(targets).toContain("mainwork branch");
    expect(targets).toContain("fix/typo");
    expect(targets).not.toContain(`${CHAT}chat`);
  });
});
