// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  asChangeList,
  asCommitList,
  branchLine,
  byCommit,
  byFolder,
  ChangesContext,
  folderLine,
  totals,
  useReadChanges,
} from "../src/renderer/changes/changes";
import { ChangesPanel } from "../src/renderer/changes/ChangesPanel";
import { openChange } from "../src/renderer/changes/selection";
import { allowed } from "../src/main/agentd";
import { splitRows } from "../src/renderer/design/DiffTable";
import type { DiffLine } from "../src/main/diff";
import { FOLLOW_MS } from "../src/renderer/chats/api";
import type { ListedChat } from "../src/renderer/chats/list";
import { openChat, OpenChatContext, type OpenChat } from "../src/renderer/chats/open";
import type { LiveState } from "../src/renderer/tasks/state";
import { fakeDictation, type FakeDictation } from "./fixtures/dictation";
import { agent, live } from "./fixtures/live";

const LEAD = "lead-1a2b";
const CORE = "core-3f2a";
const UI = "ui-5e6f";
const FOLDER = "~/src/my-app";

const file = (path: string, fields: object = {}) => ({
  path,
  status: "M",
  added: 2,
  removed: 1,
  binary: false,
  too_large: false,
  untracked: false,
  submodule: false,
  ...fields,
});

const PATCH = [
  "diff --git a/src/login.ts b/src/login.ts",
  "--- a/src/login.ts",
  "+++ b/src/login.ts",
  "@@ -4,2 +4,3 @@",
  " const a = 1;",
  "-const b = 1;",
  "+const b = 2;",
  "+const c = 3;",
  "",
].join("\n");

const inGit = (status: "running" | "done" = "done") =>
  live([
    agent(LEAD, { name: "lead", role: "lead", branch: null, cwd: FOLDER }),
    agent(CORE, { name: "core", parent_id: LEAD, status }),
  ]);

/** A chat of a folder of several repositories, which changed two of them. */
function acrossRepos(): LiveState {
  const state = withoutGit();
  const repo = (name: string, changed = true) => ({
    ...{ name, changed, branch: `orch/${LEAD}`, base: "main", added: 2, removed: 1 },
  });
  state.projects[0].agents[1].repos = [repo("backend"), repo("docs", false), repo("frontend")];
  const about = (name: string) => ({ name, base: "main", requested_base: "main", base_fallback: false });
  list = { ...list, base: "my-app", repos: [about("backend"), about("frontend")] };
  files = [file("compose.yml"), file("backend/api.ts"), file("frontend/src/login.ts")];
  patches = Object.fromEntries(
    ["compose.yml", "backend/api.ts", "frontend/src/login.ts"].map((path) => [path, { patch: PATCH }]),
  );
  return state;
}

function withoutGit(): LiveState {
  const state = live([
    agent(CORE, { name: "core", parent_id: LEAD, branch: null, cwd: "/work/copies/lead" }),
    agent(LEAD, { name: "lead", role: "lead", branch: null, cwd: "/work/copies/lead" }),
  ]);
  Object.assign(state.projects[0], { git: false, base_branch: "" });
  return state;
}

let files: object[];
let list: object;
let patches: Record<string, object>;
let commits: object | Error;
let replies: Record<string, object[]>;
/** The requests that fail, by the last part of their path, and why: for as long as they are set. */
let failures: Record<string, string>;
let call: ReturnType<typeof vi.fn>;

let dictation: FakeDictation;
vi.mock("../src/renderer/dictation/capture", () => ({
  startCapture: async () => ({ stop: () => {} }),
}));

beforeEach(() => {
  files = [file("README.md", { added: 1, removed: 0 }), file("src/login.ts")];
  list = { base: "main", requested_base: "main", base_fallback: false, truncated: false };
  patches = { "README.md": { patch: "" }, "src/login.ts": { patch: PATCH } };
  replies = {};
  failures = {};
  commits = { commits: [], total: 0, truncated: false, upstream: null, unpushed: null };
  call = vi.fn(async (method: string, path: string) => {
    // The main process refuses what it doesn't list.
    if (!allowed(method, path)) throw new Error(`not allowed: ${method} ${path}`);
    const failure = failures[new URL(path, "http://x").pathname.split("/").at(-1)!];
    if (failure !== undefined) throw new Error(failure);
    if (method === "POST") return replies[path.split("/").at(-1)!].shift();
    if (path.endsWith("/code/changes")) return { ...list, files, total: files.length };
    if (path.endsWith("/code/uncommitted")) return { message: "", repos: [] };
    if (path.endsWith("/code/commits")) {
      if (commits instanceof Error) throw commits;
      return commits;
    }
    const asked = new URL(path, "http://x").searchParams.get("path")!;
    return patches[asked];
  });
  window.openfleet = {
    // What the live state reads: none comes.
    agentd: { call, current: async () => null, onState: () => () => {} },
    dictation: (dictation = fakeDictation()).api,
    service: { status: async () => null, onStatus: () => () => {} },
  } as unknown as typeof window.openfleet;
  openChange(LEAD, null, null);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Tab({ chat, shown = true }: { chat: OpenChat | null; shown?: boolean }) {
  const changes = useReadChanges(chat, 1, shown);
  return (
    <OpenChatContext.Provider value={chat}>
      <ChangesContext.Provider value={changes}>
        <ChangesPanel />
      </ChangesContext.Provider>
    </OpenChatContext.Provider>
  );
}

const chatIn = (state: LiveState, row?: Partial<ListedChat>) =>
  openChat(LEAD, state, row ? [{ id: LEAD, title: "", state: "", workflow: "", ...row }] : []);

const open = (state: LiveState) => render(<Tab chat={chatIn(state)} />);
const lists = () => call.mock.calls.filter(([, path]) => String(path).endsWith("/code/changes"));
const view = async (name: string) => {
  await userEvent.click(within(diff()).getByRole("button", { name: /^Split/ }));
  await userEvent.click(screen.getByRole("menuitemcheckbox", { name }));
};
const diff = () => screen.getByRole("region", { name: "Diff" });

describe("whose changes a chat has", () => {
  it("has none before a change needs a worktree", () => {
    const state = live([agent(LEAD, { role: "lead", branch: null, cwd: FOLDER })]);
    expect(chatIn(state)?.owners).toEqual([]);
  });

  it("has the worktree of the agent the service names, archived or not", () => {
    expect(chatIn(inGit())?.owners).toEqual([CORE]);
    const gone = live([agent(LEAD, { role: "lead", branch: null, cwd: FOLDER })]);
    expect(chatIn(gone, { worktree_agent: CORE })?.owners).toEqual([CORE]);
  });

  it("has the lead's copy without Git, whoever comes first in it", () => {
    expect(chatIn(withoutGit())?.owners).toEqual([LEAD]);
  });
});

describe("the list", () => {
  it("counts lines and groups by folder, also around a folder inside", () => {
    const parsed = asChangeList({
      files: [file("a/b.ts"), file("a/c/d.png", { added: null, removed: null }), file("a/e.ts")],
    });
    expect(totals(parsed)).toEqual({ added: 4, removed: 2 });
    expect(byFolder(parsed!.files).map(([name, in_]) => [name, in_.length])).toEqual([
      ["a", 2],
      ["a/c", 1],
    ]);
    expect(totals(asChangeList({ files: [] }))).toBeNull();
    expect(asChangeList({})).toBeNull();
  });

  it("says how many commits the branch has, and whether they are pushed", () => {
    const changes = asChangeList({ files: [file("a.ts")], total: 5 })!;
    const branch = (fields: object) =>
      asCommitList({ commits: [{ sha: "c0ffee", files: ["a.ts", 7] }], total: 3, ...fields });
    expect(branch({})?.commits[0]).toEqual({
      sha: "c0ffee",
      author: "",
      date: "",
      subject: "",
      files: ["a.ts"],
    });
    expect(branchLine(changes, branch({}))).toBe("5 files · 3 commits · not pushed");
    expect(branchLine(changes, branch({ upstream: "origin/x", unpushed: 0 }))).toBe(
      "5 files · 3 commits · pushed",
    );
    expect(branchLine(changes, branch({ upstream: "origin/x", unpushed: 1, total: 1 }))).toBe(
      "5 files · 1 commit · 1 not pushed",
    );
    expect(branchLine(changes, null)).toBe("5 files");
    expect(asCommitList({})).toBeNull();
  });
});

describe("ChangesPanel", () => {
  it("says so without a chat, and without a branch", () => {
    const { rerender } = render(<Tab chat={null} />);
    expect(screen.getByText("A chat's changes show here.")).toBeTruthy();
    const state = live([agent(LEAD, { role: "lead", branch: null, cwd: FOLDER })]);
    rerender(<Tab chat={chatIn(state)} />);
    expect(screen.getByText("No changes yet.")).toBeTruthy();
    expect(call).not.toHaveBeenCalled();
  });

  it("lists the files against the base, and shows the picked one's numbered lines", async () => {
    open(inGit());
    const listed = await screen.findByRole("region", { name: "Changed files" });
    await within(listed).findByText(/^2 files/);
    await userEvent.click(within(listed).getByRole("button", { name: /login\.ts/ }));
    const table = await within(diff()).findByRole("table", { name: "Changes to src/login.ts" });
    const rows = [...table.querySelectorAll("tr")].map((row) =>
      [...row.querySelectorAll("td")].map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      ["4", "", "const a = 1;"],
      ["5", "-", "const b = 1;"],
      ["5", "+", "const b = 2;"],
      ["6", "+", "const c = 3;"],
    ]);
    expect(listed.querySelector(".changes-branch")?.textContent).toBe(
      "2 files · 0 commits · not pushed",
    );
    // With Git there is nothing to apply, and a branch to undo with.
    expect(screen.queryByRole("button", { name: /Apply|Undo/ })).toBeNull();
  });

  it("says why a file has no lines to show, and marks a submodule", async () => {
    files = [
      file("logo.png", { binary: true, added: null, removed: null }),
      file("vendor/lib", { submodule: true, added: 1, removed: 1 }),
    ];
    patches = {
      "logo.png": { patch: null, binary: true },
      "vendor/lib": { patch: PATCH, truncated: true },
    };
    open(inGit());
    expect(await screen.findByText("A binary file.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /^lib/ }));
    expect(await screen.findByText("The diff is cut short here.")).toBeTruthy();
    expect(screen.getAllByText("submodule").length).toBeGreaterThan(0);
  });

  it("shows the file an edit card opened, also once it has no changes", async () => {
    openChange(LEAD, "src/login.ts", CORE);
    open(inGit());
    expect(await within(await screen.findByRole("table")).findByText(/const c = 3/)).toBeTruthy();
    act(() => openChange(LEAD, "src/gone.ts", CORE));
    expect(diff().textContent).toContain("src/gone.ts has no changes now.");
  });

  it("offers each agent's changes when they have worktrees of their own", async () => {
    const state = inGit();
    state.projects[0].agents.push(agent(UI, { name: "ui", parent_id: LEAD }));
    open(state);
    const which = await screen.findByRole("combobox", { name: "Changes of" });
    await userEvent.selectOptions(which, "ui");
    await waitFor(() =>
      expect(lists().at(-1)).toEqual(["GET", `/api/agents/${UI}/code/changes`]),
    );
  });

  it("reads again while an agent works and the tab shows, and not after", async () => {
    vi.useFakeTimers();
    const { rerender } = render(<Tab chat={chatIn(inGit("running"))} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const before = lists().length;
    await act(() => vi.advanceTimersByTimeAsync(FOLLOW_MS));
    expect(lists().length).toBe(before + 1);
    rerender(<Tab chat={chatIn(inGit("running"))} shown={false} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const hidden = lists().length;
    await act(() => vi.advanceTimersByTimeAsync(FOLLOW_MS * 2));
    expect(lists().length).toBe(hidden);
  });

  it("shows the list when the commits cannot be read, and does not ask without Git", async () => {
    commits = new Error("git log: failed");
    const { unmount } = open(inGit());
    await screen.findByText(/^2 files/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.querySelector(".changes-branch")?.textContent).toBe("2 files");
    unmount();

    call.mockClear();
    open(withoutGit());
    await screen.findByText(/^2 files/);
    expect(call.mock.calls.some(([, path]) => String(path).endsWith("/commits"))).toBe(false);
    expect(document.querySelector(".changes-branch")?.textContent).toBe("2 files");
  });

  it("keeps the list when a later read fails, and says why", async () => {
    const { rerender } = open(inGit("running"));
    await screen.findByText(/^2 files/);
    failures.changes = "git diff: failed";
    rerender(<Tab chat={chatIn(inGit("done"))} />);
    expect((await screen.findByRole("alert")).textContent).toBe("git diff: failed");
    expect(screen.getByText(/^2 files/)).toBeTruthy();
  });
});

describe("the split view", () => {
  const line = (kind: DiffLine["kind"], text: string, oldLine?: number, newLine?: number) => ({
    kind,
    text,
    oldLine,
    newLine,
  });

  it("pairs each run of removed lines with the added ones after it", () => {
    const lines = [
      line("hunk", "@@ -1,4 +1,4 @@"),
      line("context", "a", 1, 1),
      line("del", "b", 2),
      line("del", "c", 3),
      line("add", "B", undefined, 2),
      line("add", "x", undefined, 3),
      line("add", "y", undefined, 4),
      line("del", "d", 4),
    ];
    const shown = splitRows(lines).map((row) =>
      "hunk" in row ? "hunk" : [row.left?.[0].text ?? null, row.right?.[0].text ?? null],
    );
    expect(shown).toEqual([
      "hunk",
      ["a", "a"],
      ["b", "B"],
      ["c", "x"],
      [null, "y"],
      ["d", null],
    ]);
  });

  it("shows the file before beside after, and still comments on a line", async () => {
    replies.messages = [{}];
    openChange(LEAD, "src/login.ts", CORE);
    open(inGit());
    await within(diff()).findByRole("table");
    await view("Split");
    const table = within(diff()).getByRole("table", { name: "Changes to src/login.ts" });
    const rows = [...table.querySelectorAll("tr")].map((row) =>
      [...row.querySelectorAll("td")].map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      ["4", "", "const a = 1;", "4", "", "const a = 1;"],
      ["5", "-", "const b = 1;", "5", "+", "const b = 2;"],
      ["", "", "", "6", "+", "const c = 3;"],
    ]);
    // A context line is picked once, by its number after the change.
    expect(within(table).getAllByRole("button", { name: "Comment on line 4" })).toHaveLength(1);
    await userEvent.click(within(table).getAllByRole("button", { name: "Comment on line 5" })[1]);
    expect(within(table).getByRole("textbox", { name: "Your comment on line 5" })).toBeTruthy();
    expect(table.querySelectorAll("tr.threads td")[0].getAttribute("colspan")).toBe("6");

    await view("Unified");
    expect(within(diff()).getByRole("table").hasAttribute("data-split")).toBe(false);
  });
});

describe("grouping the files", () => {
  const COMMIT = { sha: "c0ffee1234", author: "t", date: "", subject: "Fix login" };

  it("puts each file under the commits that changed it, then what is not committed", () => {
    const parsed = asChangeList({ files: [file("a.ts"), file("b.ts"), file("c.ts")] })!;
    const list = asCommitList({
      commits: [
        { ...COMMIT, sha: "2", files: ["a.ts", "gone.ts"] },
        { ...COMMIT, sha: "1", files: ["a.ts", "b.ts"] },
        { ...COMMIT, sha: "0", files: ["gone.ts"] },
      ],
      total: 3,
    })!;
    expect(
      byCommit(parsed.files, list).map(({ commit, files: in_ }) => [
        commit?.sha ?? null,
        in_.map((each) => each.path),
      ]),
    ).toEqual([
      ["2", ["a.ts"]],
      ["1", ["a.ts", "b.ts"]],
      [null, ["c.ts"]],
    ]);
  });

  it("lists the files by commit, with who changed them", async () => {
    commits = {
      commits: [{ ...COMMIT, files: ["src/login.ts"] }],
      total: 1,
      upstream: null,
      unpushed: null,
    };
    open(inGit());
    const listed = await screen.findByRole("region", { name: "Changed files" });
    await within(listed).findByText(/^2 files/);
    await userEvent.click(within(listed).getByRole("button", { name: "By commit" }));
    const fix = within(listed).getByRole("region", { name: "Fix login" });
    expect(fix.querySelector("h3")?.textContent).toBe("Fix loginc0ffee1");
    expect(within(fix).getByRole("button", { name: /login\.ts/ }).textContent).toContain("+2");
    expect(within(fix).getByRole("img", { name: "core" })).toBeTruthy();
    const rest = within(listed).getByRole("region", { name: "Not committed" });
    await userEvent.click(within(rest).getByRole("button", { name: /README\.md/ }));
    expect(await within(diff()).findByText("README.md")).toBeTruthy();
  });

  it("lists each agent's files, and picks a file of another agent's worktree", async () => {
    const state = inGit();
    state.projects[0].agents.push(agent(UI, { name: "ui", parent_id: LEAD }));
    call.mockImplementation(async (_method: string, path: string) => {
      if (path === `/api/agents/${UI}/code/changes`) {
        return { ...list, files: [file("ui/button.tsx")], total: 1 };
      }
      if (path.endsWith("/code/changes")) return { ...list, files, total: files.length };
      if (path.endsWith("/code/commits")) return commits;
      if (path.endsWith("/code/uncommitted")) return { message: "", repos: [] };
      return patches[new URL(path, "http://x").searchParams.get("path")!] ?? { patch: "" };
    });
    open(state);
    const listed = await screen.findByRole("region", { name: "Changed files" });
    await within(listed).findByText(/^2 files/);
    expect(within(listed).getByRole("combobox", { name: "Changes of" })).toBeTruthy();
    await userEvent.click(within(listed).getByRole("button", { name: "By agent" }));
    // One list per agent, so no agent to pick.
    expect(within(listed).queryByRole("combobox")).toBeNull();
    const ui = await within(listed).findByRole("region", { name: "ui" });
    const core = within(listed).getByRole("region", { name: "core" });
    expect(within(core).getAllByRole("button")).toHaveLength(2);
    await userEvent.click(await within(ui).findByRole("button", { name: /button\.tsx/ }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith(
        "GET",
        `/api/agents/${UI}/code/patch?${new URLSearchParams({ path: "ui/button.tsx" })}`,
      ),
    );
    // The agent left keeps its list while it is read again.
    expect(within(within(listed).getByRole("region", { name: "core" })).getAllByRole("button"))
      .toHaveLength(2);
  });

  it("gives a shared worktree's files to the agents that own them", async () => {
    const state = live([
      agent(LEAD, { name: "lead", role: "lead", cwd: "/work/chat", owned_paths: null }),
      agent(CORE, { name: "core", parent_id: LEAD, branch: null, cwd: "/work/chat", owned_paths: ["src"] }),
    ]);
    replies.messages = [{}];
    open(state);
    const listed = await screen.findByRole("region", { name: "Changed files" });
    const login = await within(listed).findByRole("button", { name: /login\.ts/ });
    expect(within(login).getByRole("img", { name: "core" })).toBeTruthy();
    const readme = within(listed).getByRole("button", { name: /README\.md/ });
    expect(within(readme).getByRole("img", { name: "Lead" })).toBeTruthy();

    await userEvent.click(within(listed).getByRole("button", { name: "By agent" }));
    const core = within(listed).getByRole("region", { name: "core" });
    expect(within(core).getAllByRole("button")).toHaveLength(1);
    // What is asked goes to the file's own agent, not to the worktree's.
    await userEvent.click(within(core).getByRole("button", { name: /login\.ts/ }));
    await userEvent.click(await within(diff()).findByRole("button", { name: "Ask for a change" }));
    await userEvent.type(screen.getByRole("textbox"), "Keep b.");
    await userEvent.click(screen.getByRole("button", { name: "Send to core" }));
    expect(call).toHaveBeenCalledWith("POST", `/api/agents/${CORE}/messages`, expect.anything());
  });

  it("has no commits to group by without Git", async () => {
    open(withoutGit());
    const listed = await screen.findByRole("region", { name: "Changed files" });
    await within(listed).findByText(/^2 files/);
    expect(within(listed).getByRole("button", { name: "By agent" })).toBeTruthy();
    expect(within(listed).queryByRole("button", { name: "By commit" })).toBeNull();
  });
});

describe("asking the agent", () => {
  const messages = () =>
    call.mock.calls.filter(([method, path]) => method === "POST" && path.endsWith("/messages"));

  it("asks for a change to the file, from the agent whose worktree it is in", async () => {
    replies.messages = [{}];
    openChange(LEAD, "src/login.ts", CORE);
    open(inGit());
    await userEvent.click(await within(diff()).findByRole("button", { name: "Ask for a change" }));
    const box = screen.getByRole("textbox", { name: "What to change in src/login.ts" });
    const send = screen.getByRole("button", { name: "Send to core" });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(box, "Keep b at 1.");
    await userEvent.click(send);
    expect(messages()).toEqual([
      [
        "POST",
        `/api/agents/${CORE}/messages`,
        { message: "Keep b at 1.\n\nAbout `src/login.ts` in your worktree." },
      ],
    ]);
    // The box closes, and nothing says it was sent.
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(screen.queryByText(/Sent/)).toBeNull();
  });

  it("takes dictation, and sends it only once its last words are in", async () => {
    replies.messages = [{}];
    openChange(LEAD, "src/login.ts", CORE);
    open(inGit());
    await userEvent.click(await within(diff()).findByRole("button", { name: "Ask for a change" }));
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "What to change in src/login.ts" });
    const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send to core" });
    await userEvent.click(screen.getByRole("button", { name: "Dictate" }));
    await userEvent.click(await screen.findByRole("button", { name: "Stop dictating" }));
    act(() => dictation.hear("Keep b at 1."));
    expect([box.value, box.readOnly, send.disabled]).toEqual(["Keep b at 1.", false, true]);
    act(() => dictation.end());
    await userEvent.click(send);
    expect(messages()).toHaveLength(1);
  });

  it("comments on a line with the lines before it, and keeps it when sending fails", async () => {
    replies.messages = [];
    openChange(LEAD, "src/login.ts", CORE);
    open(inGit());
    const table = await within(diff()).findByRole("table");
    // A hunk's header has no number to pick.
    expect(within(table).queryAllByRole("button").map((each) => each.textContent)).toEqual([
      "4",
      "5",
      "5",
      "6",
    ]);
    await userEvent.click(within(table).getByRole("button", { name: "Comment on line 6" }));
    const box = within(table).getByRole("textbox", { name: "Your comment on line 6" });
    await userEvent.type(box, "Why c?");
    failures.messages = "core is archived";
    await userEvent.click(within(table).getByRole("button", { name: "Send to core" }));
    expect((await screen.findByRole("alert")).textContent).toBe("core is archived");
    expect((box as HTMLTextAreaElement).value).toBe("Why c?");

    failures = {};
    replies.messages = [{}];
    await userEvent.click(within(table).getByRole("button", { name: "Send to core" }));
    const fence = "```";
    expect(messages().at(-1)?.[2]).toEqual({
      message: [
        "Why c?",
        "",
        "On line 6 of `src/login.ts` in your worktree:",
        `${fence}diff`,
        " const a = 1;",
        "-const b = 1;",
        "+const b = 2;",
        "+const c = 3;",
        fence,
      ].join("\n"),
    });
    await waitFor(() => expect(within(table).queryByRole("textbox")).toBeNull());
  });

  it("sets hunks apart, by the function they are in when git names it", async () => {
    patches["src/login.ts"] = {
      patch: `${PATCH}@@ -20,1 +21,1 @@ function login() {\n x\n@@ -40,1 +41,1 @@\n y\n`,
    };
    openChange(LEAD, "src/login.ts", CORE);
    open(inGit());
    const table = await within(diff()).findByRole("table");
    const gaps = [...table.querySelectorAll('[data-kind="hunk"]')].map((row) => row.textContent);
    expect(gaps).toEqual(["function login() {", "⋯"]);
  });

  it("names a removed line by its number before the change", async () => {
    replies.messages = [{}];
    openChange(LEAD, "src/login.ts", CORE);
    open(inGit());
    const table = await within(diff()).findByRole("table");
    const removed = within(table).getAllByRole("button", { name: "Comment on line 5" })[0];
    expect(removed.closest("td")?.className).toBe("old");
    await userEvent.click(removed);
    await userEvent.type(within(table).getByRole("textbox"), "Keep it.");
    await userEvent.click(within(table).getByRole("button", { name: "Send to core" }));
    expect(String(messages().at(-1)?.[2].message)).toContain(
      "On line 5 of `src/login.ts` as it was before your change (a line you removed):",
    );
  });
});

describe("a repository", () => {
  it("reverts a file in the agent's worktree, and puts it back", async () => {
    replies.revert = [
      { path: "src/login.ts", snapshot: "100644:abc123" },
      { path: "src/login.ts", snapshot: "100644:def456" },
    ];
    openChange(LEAD, "src/login.ts", CORE);
    open(inGit());
    await userEvent.click(await within(diff()).findByRole("button", { name: "Revert file" }));
    const revert = `/api/agents/${CORE}/code/revert`;
    expect(call).toHaveBeenCalledWith("POST", revert, { path: "src/login.ts" });
    await userEvent.click(await screen.findByRole("button", { name: "Put src/login.ts back" }));
    expect(call).toHaveBeenCalledWith("POST", revert, {
      path: "src/login.ts",
      to: "100644:abc123",
    });
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Put / })).toBeNull());
  });
});

describe("a folder without Git", () => {
  it("still offers to put a file back when that fails", async () => {
    replies.undo = [{ path: "README.md", snapshot: "abc123" }];
    open(withoutGit());
    await userEvent.click(await screen.findByRole("button", { name: "Undo changes" }));
    const back = await screen.findByRole("button", { name: "Put README.md back" });
    failures.undo = "the service is down";
    await userEvent.click(back);
    expect((await screen.findByRole("alert")).textContent).toBe("the service is down");
    expect(screen.getByRole("button", { name: "Put README.md back" })).toBeTruthy();
  });

  it("undoes a file, and puts it back", async () => {
    replies.undo = [
      { path: "README.md", snapshot: "abc123" },
      { path: "README.md", snapshot: "def456" },
    ];
    open(withoutGit());
    expect(await screen.findByText(/^2 files/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Undo changes" }));
    const undo = `/api/projects/my-app/chats/${LEAD}/undo`;
    expect(call).toHaveBeenCalledWith("POST", undo, { path: "README.md" });
    await userEvent.click(await screen.findByRole("button", { name: "Put README.md back" }));
    expect(call).toHaveBeenCalledWith("POST", undo, { path: "README.md", to: "abc123" });
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Put / })).toBeNull());
  });

  it("applies to the folder, asking before it overwrites", async () => {
    replies.apply = [
      { confirm: "changed in my-app since: README.md" },
      { applied: ["README.md", "src/login.ts"], too_large: ["data.bin"] },
    ];
    open(withoutGit());
    await userEvent.click(await screen.findByRole("button", { name: "Apply to folder" }));
    expect((await screen.findByRole("alert")).textContent).toContain("since: README.md");
    files = [];
    await userEvent.click(screen.getByRole("button", { name: "Overwrite" }));
    const apply = `/api/projects/my-app/chats/${LEAD}/apply`;
    expect(call.mock.calls.filter(([method]) => method === "POST")).toEqual([
      ["POST", apply, { confirm: false }],
      ["POST", apply, { confirm: true }],
    ]);
    // Only what it left out is said.
    expect((await screen.findByRole("alert")).textContent).toBe("Too large to apply: data.bin.");
    const button = await screen.findByRole("button", { name: "Apply to folder" });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByText(/No changes against/)).toBeTruthy();
  });
});

describe("in a folder of several repositories", () => {
  const posts = () => call.mock.calls.filter(([method]) => method === "POST");

  it("names each file's repository, before its folder and its path", async () => {
    open(acrossRepos());
    expect(await screen.findByRole("region", { name: "Top folder" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "backend" })).toBeTruthy();
    const front = screen.getByRole("region", { name: "frontend · src" });
    await userEvent.click(within(front).getByRole("button", { name: /login\.ts/ }));
    expect(await within(diff()).findByText("frontend · src/login.ts")).toBeTruthy();
  });

  it("reverts a repository's file there, and undoes and applies only the others", async () => {
    replies = {
      revert: [{ path: "backend/api.ts", snapshot: "100644:ab" }, {}],
      undo: [{ path: "compose.yml", snapshot: "cd" }],
      apply: [{ applied: ["compose.yml"], too_large: [] }],
    };
    open(acrossRepos());
    await userEvent.click(await screen.findByRole("button", { name: /api\.ts/ }));
    await userEvent.click(await within(diff()).findByRole("button", { name: "Revert file" }));
    await userEvent.click(await screen.findByRole("button", { name: "Put backend/api.ts back" }));
    const revert = `/api/agents/${LEAD}/code/revert`;
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts().map((each) => each.slice(1))).toEqual([
      [revert, { path: "backend/api.ts" }],
      [revert, { path: "backend/api.ts", to: "100644:ab" }],
    ]);
    await userEvent.click(screen.getByRole("button", { name: /compose\.yml/ }));
    await userEvent.click(await within(diff()).findByRole("button", { name: "Undo changes" }));
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect(posts()[2][1]).toBe(`/api/projects/my-app/chats/${LEAD}/undo`);
    expect(screen.getByText("1 file in the folder, outside any repo: compose.yml")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(posts()).toHaveLength(4));
    expect(posts()[3][1]).toBe(`/api/projects/my-app/chats/${LEAD}/apply`);
  });

  it("names one that can't be read, and shows the others", async () => {
    const state = acrossRepos();
    list = { ...list, unreadable: ["docs"] };
    open(state);
    expect((await screen.findByRole("alert")).textContent).toContain("read docs.");
    expect(screen.getByRole("region", { name: "backend" })).toBeTruthy();
  });

  it("offers nothing to apply when only repositories changed", async () => {
    const state = acrossRepos();
    files = files.slice(1);
    open(state);
    await screen.findByRole("region", { name: "backend" });
    expect(screen.queryByRole("button", { name: /^Apply/ })).toBeNull();
  });

  it("shows one repository's files alone, until you want them all", async () => {
    openChange(LEAD, null, LEAD, "frontend");
    open(acrossRepos());
    const list = await screen.findByRole("region", { name: "Changed files" });
    await within(list).findByRole("region", { name: "frontend · src" });
    expect(within(list).queryByRole("region", { name: "backend" })).toBeNull();
    expect(within(list).queryByRole("button", { name: "Apply" })).toBeNull();
    expect(within(list).getByText("1 file")).toBeTruthy();
    // Picking a file keeps to the repository.
    await userEvent.click(within(list).getByRole("button", { name: /login\.ts/ }));
    expect(within(list).queryByRole("region", { name: "backend" })).toBeNull();
    await userEvent.click(within(list).getByRole("button", { name: "Show all changes" }));
    expect(within(list).getByRole("region", { name: "backend" })).toBeTruthy();
  });

  it("says so of a repository without changes", async () => {
    openChange(LEAD, null, LEAD, "docs");
    open(acrossRepos());
    expect(await screen.findByText("No changes in docs.")).toBeTruthy();
  });

  it("commits only in the repository shown", async () => {
    const state = acrossRepos();
    const loose = (path: string) => ({ ...file(path), version: "v1", secret: false });
    const read = call.getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
    call.mockImplementation(async (method: string, path: string, body: unknown) => {
      if (path.endsWith("/code/uncommitted")) {
        return {
          message: "Add a login",
          repos: [
            { name: "backend", files: [loose("backend/api.ts")] },
            { name: "frontend", files: [loose("frontend/src/login.ts")] },
          ],
        };
      }
      if (path.includes("/code/uncommitted/patch")) return { version: "v1", splits: false, hunks: [] };
      if (path.endsWith("/code/commit")) return {};
      return read(method, path, body);
    });
    openChange(LEAD, null, LEAD, "frontend");
    open(state);
    const commit = await screen.findByRole("button", { name: "Commit to frontend" });
    await waitFor(() => expect(commit).toHaveProperty("disabled", false));
    await userEvent.click(commit);
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0][2]).toEqual({
      message: "Add a login",
      files: [{ path: "frontend/src/login.ts", version: "v1" }],
    });
  });

  it("says what the folder's other files are", () => {
    expect(folderLine(["PLAN.md", "docs/api.md"])).toBe(
      "2 notes in the folder, outside any repo: PLAN.md, docs/api.md",
    );
    expect(folderLine(["a.md", "b.yml", "c", "d", "e"])).toBe(
      "5 files in the folder, outside any repo: a.md, b.yml, c and 2 more",
    );
  });

  it("groups by the commits of every repository, and says whether all are pushed", async () => {
    const state = acrossRepos();
    const made = (repo: string, sha: string, path: string) => ({
      ...{ sha, author: "a", date: "2026-12-24T10:00:00Z", subject: `Of ${repo}`, files: [path], repo },
    });
    const pushed = (name: string, unpushed: number | null) => ({
      ...{ name, branch: `orch/${LEAD}`, upstream: unpushed === null ? null : "origin/x", unpushed },
    });
    commits = {
      commits: [
        made("backend", "a1", "backend/api.ts"),
        made("frontend", "b2", "frontend/src/login.ts"),
      ],
      ...{ total: 2, truncated: false, upstream: null, unpushed: null },
      repos: [pushed("backend", 0), pushed("frontend", null)],
    };
    open(state);
    expect(await screen.findByText("3 files · 2 commits · not pushed")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "By commit" }));
    expect(screen.getByRole("region", { name: "backend · Of backend" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "frontend · Of frontend" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Not committed" })).toBeTruthy();
  });
});
