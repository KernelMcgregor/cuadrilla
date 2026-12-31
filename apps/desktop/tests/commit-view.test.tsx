// @vitest-environment jsdom

// Your checkout alone in Source control (docs/design/52, #781): which repositories and files are in
// the commit, the branch each commits to, one message or one each, and the ways to push.

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Change, SourceState, SyncResult } from "../src/main/source";
import { keepPage } from "../src/renderer/source/Side";
import { SourcePanel } from "../src/renderer/source/SourcePanel";
import type { LiveState } from "../src/renderer/tasks/state";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";

vi.mock("../src/renderer/source/monaco", () => ({
  createDiff: () => ({ show: () => [], split: () => {}, dark: () => {}, dispose: () => {} }),
}));

const OK: SyncResult = { ok: true };
const change = (path: string, staged: Change["staged"], unstaged: Change["unstaged"] = null): Change => ({
  path,
  from: null,
  staged,
  unstaged,
});
const source = (fields: Partial<SourceState>): SourceState => ({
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
  ...fields,
});

const NAMES = ["frontend", "backend"] as const;
let sources: Record<string, SourceState>;
const mocks = {
  stage: vi.fn(),
  unstage: vi.fn(),
  commit: vi.fn(),
  commitPush: vi.fn(),
  sync: vi.fn(),
  switchBranch: vi.fn(),
  createBranch: vi.fn(),
  openBranchPull: vi.fn(),
};

function setUp(state: LiveState, names: readonly string[]) {
  window.openfleet = {
    folder: fakeFolder(),
    issues: noIssues(),
    service: { status: async () => ({ state: "running" }), onStatus: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      call: async () => ({}),
      current: async () => state,
      watchEvents: () => () => {},
      watchChat: () => () => {},
      onState: () => () => {},
    },
    git: {
      ...noGit(),
      ...mocks,
      repos: async () =>
        names.map((name) => ({ name, branch: "main", head: "0123456", ahead: 0, behind: 0, changes: 1 })),
      source: async (repo?: string) => sources[repo ?? ""] ?? null,
      pulls: async () => ({ ok: true, host: "github.com", pulls: [] }),
      branches: async () => ({
        local: ["main", "topic"].map((name) => ({
          name,
          head: "a".repeat(40),
          current: name === "main",
          worktree: false,
          pushed: name,
        })),
        remote: [],
      }),
      remoteBranches: async () => ["origin/develop", "origin/main", "origin/release/2.5"],
    },
  } as unknown as typeof window.openfleet;
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset().mockResolvedValue(OK);
  mocks.openBranchPull.mockResolvedValue({ ok: true, number: 12, url: "https://example.com/12" });
  sources = {
    frontend: source({
      branch: "release/2.5",
      upstream: "origin/release/2.5",
      changes: [change("src/a.ts", "modified"), change("src/b.ts", "added", "modified")],
    }),
    backend: source({
      branch: "develop",
      upstream: "origin/develop",
      ahead: 2,
      changes: [change("app/settings.py", null, "modified")],
    }),
  };
  const state = live([agent("lead-1a2b", { role: "lead", branch: "" })]);
  Object.assign(state.projects[0], {
    base_branch: "",
    git: false,
    repos: NAMES.map((name) => ({ name, path: `~/src/my-app/${name}`, branch: "main" })),
  });
  setUp(state, NAMES);
});

afterEach(() => {
  cleanup();
  keepPage("changes");
});

async function show() {
  render(<SourcePanel onStartChat={() => {}} />);
  await userEvent.click(await screen.findByRole("button", { name: /^All tasks/ }));
  await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Your checkout" }));
  const view = await screen.findByRole("group", { name: "Commit your checkout" });
  await within(view).findAllByRole("region");
  return within(view);
}
type View = Awaited<ReturnType<typeof show>>;
const card = (view: View, name: string) => within(view.getByRole("region", { name }));
const box = (view: View, name: string) => view.getByRole("checkbox", { name }) as HTMLInputElement;
const write = (view: View, text: string) =>
  userEvent.type(view.getByRole("textbox", { name: "Commit message" }), text);
const pushMenu = async (view: View) => {
  await userEvent.click(view.getByRole("button", { name: /^Commit and push/ }));
  return within(screen.getByRole("menu", { name: "Commit and push" }));
};

describe("what is in the commit", () => {
  it("ticks what is staged, in part too, and puts its repository first", async () => {
    const view = await show();
    expect(view.getAllByRole("region").map((each) => each.getAttribute("aria-label"))).toEqual([
      "frontend",
      "backend",
    ]);
    expect([box(view, "Commit frontend").checked, box(view, "Commit backend").checked]).toEqual([true, false]);
    expect([box(view, "Commit src/a.ts").checked, box(view, "Commit src/b.ts").indeterminate]).toEqual([true, true]);
    expect(view.getByText("2 files in frontend")).toBeTruthy();
    expect(card(view, "frontend").getByRole("button", { name: /Commit frontend to release\/2.5/ })).toBeTruthy();
  });

  it("stages a file as you tick it, and a repository's all", async () => {
    const view = await show();
    await userEvent.click(box(view, "Commit app/settings.py"));
    expect(mocks.stage).toHaveBeenLastCalledWith(["app/settings.py"], "backend");
    await userEvent.click(box(view, "Commit src/a.ts"));
    expect(mocks.unstage).toHaveBeenLastCalledWith(["src/a.ts"], "frontend");
    await userEvent.click(box(view, "Commit backend"));
    expect(mocks.stage).toHaveBeenCalledTimes(2);
  });

  it("leaves out an unticked repository, and keeps what is staged in it", async () => {
    sources.backend.changes = [change("app/settings.py", "modified")];
    const view = await show();
    expect(view.getByText("3 files in 2 repositories")).toBeTruthy();
    await userEvent.click(box(view, "Commit backend"));
    expect(mocks.unstage).not.toHaveBeenCalled();
    await write(view, "Fix");
    await userEvent.click(view.getByRole("button", { name: "Commit" }));
    expect(mocks.commit.mock.calls).toEqual([["Fix", "frontend", undefined, "release/2.5"]]);
  });

  it("commits nothing without a file or a message, and says which", async () => {
    const view = await show();
    const commit = view.getByRole("button", { name: "Commit" }) as HTMLButtonElement;
    expect([commit.disabled, commit.title]).toEqual([true, "Write a message for the commit."]);
    await userEvent.click(box(view, "Commit frontend"));
    expect(commit.title).toBe("Tick the files to commit.");
  });
});

describe("the message", () => {
  beforeEach(() => {
    sources.backend.changes = [change("app/settings.py", "modified")];
  });

  it("is one for every repository, emptied once all have it", async () => {
    const view = await show();
    await write(view, "Fix the banner{Control>}{Enter}{/Control}");
    await waitFor(() =>
      expect(mocks.commit.mock.calls).toEqual([
        ["Fix the banner", "frontend", undefined, "release/2.5"],
        ["Fix the banner", "backend", undefined, "develop"],
      ]),
    );
    await waitFor(() =>
      expect((view.getByRole("textbox", { name: "Commit message" }) as HTMLInputElement).value).toBe(""),
    );
  });

  it("stays when a repository refuses it, and says why there", async () => {
    mocks.commit.mockResolvedValueOnce(OK).mockResolvedValueOnce({ ok: false, error: "lint failed" });
    const view = await show();
    await write(view, "Fix{Control>}{Enter}{/Control}");
    expect((await card(view, "backend").findByRole("alert")).textContent).toBe("lint failed");
    expect((view.getByRole("textbox", { name: "Commit message" }) as HTMLInputElement).value).toBe("Fix");
  });

  it("is one for each when you want", async () => {
    const view = await show();
    await userEvent.click(view.getByRole("checkbox", { name: "A message for each repository" }));
    await userEvent.type(card(view, "frontend").getByRole("textbox", { name: "Commit message" }), "Wrap");
    expect((view.getByRole("button", { name: "Commit" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(card(view, "backend").getByRole("textbox", { name: "Commit message" }), "Raise");
    await userEvent.click(view.getByRole("button", { name: "Commit" }));
    await waitFor(() =>
      expect(mocks.commit.mock.calls).toEqual([
        ["Wrap", "frontend", undefined, "release/2.5"],
        ["Raise", "backend", undefined, "develop"],
      ]),
    );
  });
});

describe("pushing", () => {
  it("pushes to the branch's remote, and the other repository's commits unless you untick them", async () => {
    const view = await show();
    await write(view, "Fix");
    let menu = await pushMenu(view);
    expect(menu.getByText("to origin/release/2.5")).toBeTruthy();
    await userEvent.click(menu.getByRole("menuitem", { name: /^Commit and push ?to origin/ }));
    expect(mocks.commitPush.mock.calls).toEqual([["Fix", undefined, "frontend", "release/2.5"]]);
    await waitFor(() => expect(mocks.sync.mock.calls).toEqual([["push", "backend"]]));

    await write(view, "Again");
    menu = await pushMenu(view);
    await userEvent.click(menu.getByRole("checkbox", { name: "Also push backend’s 2 commits" }));
    await userEvent.click(menu.getByRole("menuitem", { name: /^Commit and push ?to origin/ }));
    await waitFor(() => expect(mocks.commitPush).toHaveBeenCalledTimes(2));
    expect(mocks.sync).toHaveBeenCalledTimes(1);
  });

  it("pushes to another branch, one that is there or a new one", async () => {
    const view = await show();
    await write(view, "Fix");
    await userEvent.click((await pushMenu(view)).getByRole("menuitem", { name: /to another branch/ }));
    const dialog = within(screen.getByRole("dialog"));
    await userEvent.type(dialog.getByRole("combobox", { name: "Remote branch in frontend" }), "try/banner");
    await userEvent.click(dialog.getByRole("button", { name: "Commit and push" }));
    expect(mocks.commitPush).toHaveBeenCalledWith("Fix", "try/banner", "frontend", "release/2.5");
  });

  it("opens a pull request into the branch you pick, once pushed", async () => {
    const view = await show();
    await write(view, "Fix the banner");
    await userEvent.click((await pushMenu(view)).getByRole("menuitem", { name: /open a pull request/ }));
    const dialog = within(screen.getByRole("dialog"));
    const base = dialog.getByRole("combobox", { name: "release/2.5 in frontend into" }) as HTMLSelectElement;
    await waitFor(() => expect(base.value).toBe("main"));
    expect([...base.options].map((each) => each.value)).toEqual(["develop", "main"]);
    await userEvent.selectOptions(base, "develop");
    await userEvent.click(dialog.getByRole("button", { name: "Commit, push and open" }));
    await waitFor(() =>
      expect(mocks.openBranchPull).toHaveBeenCalledWith(
        { base: "develop", title: "Fix the banner", body: "" },
        "frontend",
      ),
    );
  });

  it("opens none when the push failed, and clears the message of a commit that was made", async () => {
    mocks.commitPush.mockResolvedValue({ ok: false, error: "Committed, but not pushed:\nrejected", committed: true });
    const view = await show();
    await write(view, "Fix");
    await userEvent.click((await pushMenu(view)).getByRole("menuitem", { name: /open a pull request/ }));
    const open = within(screen.getByRole("dialog")).getByRole("button", { name: "Commit, push and open" });
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(open);
    expect((await card(view, "frontend").findByRole("alert")).textContent).toContain("not pushed");
    expect(mocks.openBranchPull).not.toHaveBeenCalled();
    expect((view.getByRole("textbox", { name: "Commit message" }) as HTMLInputElement).value).toBe("");
  });

  it("pushes nothing else once a commit failed", async () => {
    mocks.commitPush.mockResolvedValue({ ok: false, error: "lint failed" });
    const view = await show();
    await write(view, "Fix");
    await userEvent.click((await pushMenu(view)).getByRole("menuitem", { name: /^Commit and push ?to origin/ }));
    await card(view, "frontend").findByRole("alert");
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("has a row for what isn't pushed, a branch the remote doesn't have too", async () => {
    sources.frontend = { ...sources.frontend, upstream: null, ahead: null };
    const view = await show();
    expect(card(view, "backend").getByText("↑2 commits not pushed to origin/develop")).toBeTruthy();
    expect(card(view, "frontend").getByText("release/2.5 isn't on origin yet")).toBeTruthy();
    await userEvent.click(view.getByRole("button", { name: "Push backend" }));
    expect(mocks.sync).toHaveBeenCalledWith("push", "backend");
  });

  it("can't push without a remote, and still commits", async () => {
    sources.frontend = { ...sources.frontend, upstream: null, remotes: [] };
    const view = await show();
    await write(view, "Fix");
    const push = view.getByRole("button", { name: /^Commit and push/ }) as HTMLButtonElement;
    expect([push.disabled, push.title]).toEqual([true, "frontend has no remote."]);
    expect((view.getByRole("button", { name: "Commit" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("the branch", () => {
  const open = async (view: View) => {
    await userEvent.click(view.getByRole("button", { name: /^Commit frontend to/ }));
    return within(await screen.findByRole("dialog", { name: "Branches" }));
  };

  it("takes the changes to the one you pick, and says when it can't", async () => {
    mocks.switchBranch.mockResolvedValue({ ok: false, error: "Your changes can't go to topic." });
    const view = await show();
    await userEvent.click(await (await open(view)).findByRole("button", { name: "topic" }));
    expect(mocks.switchBranch).toHaveBeenCalledWith("topic", "frontend");
    expect((await card(view, "frontend").findByRole("alert")).textContent).toBe("Your changes can't go to topic.");
  });

  it("starts a new one from any branch or commit, in the repositories you tick", async () => {
    const view = await show();
    await userEvent.click((await open(view)).getByRole("button", { name: "New branch from…" }));
    const dialog = within(screen.getByRole("dialog", { name: "New branch" }));
    await userEvent.type(dialog.getByRole("textbox", { name: "Name" }), "hotfix");
    await userEvent.type(dialog.getByRole("combobox", { name: "From" }), "origin/main");
    expect((dialog.getByRole("checkbox", { name: "frontend" }) as HTMLInputElement).checked).toBe(true);
    await userEvent.click(dialog.getByRole("checkbox", { name: "backend" }));
    await userEvent.click(dialog.getByRole("button", { name: "Create" }));
    expect(mocks.createBranch).toHaveBeenCalledWith("hotfix", "origin/main", ["frontend", "backend"]);
  });
});

it("has the one repository of a folder under the project's name", async () => {
  sources = { "": source({ changes: [change("a.ts", "modified")] }) };
  setUp(live([agent("lead-1a2b", { role: "lead" })]), ["my-app"]);
  const view = await show();
  expect(view.getByText("1 file")).toBeTruthy();
  await write(view, "Fix");
  await userEvent.click(view.getByRole("button", { name: "Commit" }));
  expect(mocks.commit).toHaveBeenCalledWith("Fix", undefined, undefined, "main");
  expect(card(view, "my-app").getByRole("checkbox", { name: "Commit my-app" })).toBeTruthy();
});
