// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { allowed } from "../src/main/agentd";
import { ChangesContext, useReadChanges } from "../src/renderer/changes/changes";
import { ChangesPanel } from "../src/renderer/changes/ChangesPanel";
import { openChange } from "../src/renderer/changes/selection";
import { hunkKeys } from "../src/renderer/changes/uncommitted";
import { FOLLOW_MS } from "../src/renderer/chats/api";
import { openChat, OpenChatContext } from "../src/renderer/chats/open";
import { agent, live } from "./fixtures/live";

const LEAD = "lead-1a2b";
const CODE = `/api/agents/${LEAD}/code`;

const file = (path: string, fields: object = {}) => ({
  path,
  status: "M",
  added: 2,
  removed: 1,
  binary: false,
  too_large: false,
  untracked: false,
  submodule: false,
  version: `v1 ${path}`,
  secret: false,
  ...fields,
});
const hunk = (at: number, ...lines: string[]) => ({ header: `@@ -${at},1 +${at},2 @@ f() {`, lines });

const KEEP = hunk(4, " a", "+keep");
const LOG = hunk(20, " b", "+console.log()");
const LAST = hunk(40, " c", "-old", "+new");

let repos: { name: string | null; files: ReturnType<typeof file>[]; truncated?: boolean }[];
let committed: ReturnType<typeof file>[];
let hunks: Record<string, object>;
type Sent = { message: string; files: { path: string; version: string; hunks?: number[] }[] };
let commit: Mock<(body: Sent) => Promise<object>>;
let call: Mock<(method: string, path: string, body?: unknown) => Promise<unknown>>;

const of = (path: string, list: object[], fields: object = {}) => ({
  ...{ path, version: `v1 ${path}`, binary: false, too_large: false, truncated: false },
  ...{ splits: list.length > 1, hunks: list, ...fields },
});

beforeEach(() => {
  repos = [{ name: null, files: [file("src/app.ts"), file("src/new.ts", { status: "A" })] }];
  committed = [];
  hunks = {
    "src/app.ts": of("src/app.ts", [KEEP, LOG, LAST]),
    "src/new.ts": of("src/new.ts", [hunk(0, "+n")]),
  };
  commit = vi.fn(async (_body: Sent) => ({ commit: "c0ffee" }));
  call = vi.fn(async (method: string, path: string, body?: unknown) => {
    if (!allowed(method, path)) throw new Error(`not allowed: ${method} ${path}`);
    if (method === "POST" && path === `${CODE}/commit`) return commit(body as Sent);
    if (method === "POST") return { path: "src/app.ts", snapshot: "100644:abc" };
    if (path === `${CODE}/uncommitted`) return { message: "Export to CSV", repos };
    if (path === `${CODE}/commits`) return { commits: [], total: 0 };
    if (path === `${CODE}/changes`) {
      const about = repos.filter((repo) => repo.name !== null);
      const files = [...repos.flatMap((repo) => repo.files), ...committed];
      return { base: "main", files, total: files.length, repos: about.map(({ name }) => ({ name })) };
    }
    const asked = new URL(path, "http://x").searchParams.get("path")!;
    return path.includes("/uncommitted/") ? hunks[asked] : { patch: "" };
  });
  window.openfleet = {
    agentd: { call, current: async () => null, onState: () => () => {} },
    service: { status: async () => null, onStatus: () => () => {} },
  } as unknown as typeof window.openfleet;
  openChange(LEAD, null, null);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Tab({ status = "done", git = true }: { status?: "done" | "running"; git?: boolean }) {
  const state = live([
    agent(LEAD, { name: "lead", role: "lead", cwd: "/work/chat", status, ...(!git && { branch: null }) }),
  ]);
  if (!git) {
    Object.assign(state.projects[0], { git: false, base_branch: "" });
    const about = { changed: true, branch: `orch/${LEAD}`, base: "main", added: 1, removed: 0 };
    state.projects[0].agents[0].repos = ["backend", "frontend"].map((name) => ({ name, ...about }));
  }
  const chat = openChat(LEAD, state, []);
  const changes = useReadChanges(chat, 1, true);
  return (
    <OpenChatContext.Provider value={chat}>
      <ChangesContext.Provider value={changes}>
        <ChangesPanel />
      </ChangesContext.Provider>
    </OpenChatContext.Provider>
  );
}

const tick = (name: string) => screen.getByRole("checkbox", { name: `Commit ${name}` }) as HTMLInputElement;
const button = (name = "Commit") => screen.getByRole("button", { name }) as HTMLButtonElement;
const sent = () => commit.mock.calls.map(([body]) => body);
const ready = (name?: string) => waitFor(() => expect(button(name).disabled).toBe(false));

describe("choosing what to commit", () => {
  it("has everything ticked, and commits it whole with the drafted message", async () => {
    render(<Tab />);
    await screen.findByRole("checkbox", { name: "Commit hunk 3" });
    expect(screen.getAllByRole("checkbox").every((box) => (box as HTMLInputElement).checked)).toBe(true);
    expect(screen.getByText("2 of 2 files")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "By file" })).toBeNull();
    await ready();
    repos = [];
    await userEvent.click(button());
    expect(sent()).toEqual([
      {
        message: "Export to CSV",
        files: [
          { path: "src/app.ts", version: "v1 src/app.ts" },
          { path: "src/new.ts", version: "v1 src/new.ts" },
        ],
      },
    ]);
    // Nothing is left: the tab is as it always was.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Commit" })).toBeNull());
  });

  it("leaves out what is unticked, and keeps it unticked once the rest is committed", async () => {
    render(<Tab />);
    await userEvent.click(await screen.findByRole("checkbox", { name: "Commit hunk 2" }));
    await userEvent.click(tick("src/new.ts"));
    expect(tick("src/app.ts").indeterminate).toBe(true);
    expect(screen.getByText("1 of 2 files")).toBeTruthy();
    await userEvent.type(screen.getByRole("textbox", { name: "Commit description" }), "With a button.");
    await ready();
    // What is left has other numbers and another version.
    repos = [{ name: null, files: [file("src/app.ts", { version: "v2" }), file("src/new.ts", { version: "v2" })] }];
    hunks["src/app.ts"] = of("src/app.ts", [{ ...LOG, header: "@@ -21,1 +21,2 @@" }], { version: "v2" });
    await userEvent.click(button());
    expect(sent()).toEqual([
      {
        message: "Export to CSV\n\nWith a button.",
        files: [{ path: "src/app.ts", version: "v1 src/app.ts", hunks: [0, 2] }],
      },
    ]);
    await screen.findByText("0 of 2 files");
    expect(tick("hunk 1").checked).toBe(false);
    expect(button().disabled).toBe(true);
    // The message is drafted anew.
    expect((screen.getByRole("textbox", { name: "Commit description" }) as HTMLTextAreaElement).value).toBe("");

    await userEvent.click(tick("src/app.ts"));
    await ready();
    await userEvent.click(button());
    expect(sent()[1].files).toEqual([{ path: "src/app.ts", version: "v2" }]);
  });

  it("ticks the whole file again from a part of it, and by its last hunk", async () => {
    render(<Tab />);
    await userEvent.click(await screen.findByRole("checkbox", { name: "Commit hunk 1" }));
    await userEvent.click(tick("src/app.ts"));
    expect(tick("hunk 1").checked).toBe(true);
    for (const n of [1, 2, 3]) await userEvent.click(tick(`hunk ${n}`));
    expect(tick("src/app.ts").checked).toBe(false);
    await userEvent.click(tick("hunk 2"));
    expect(tick("src/app.ts").indeterminate).toBe(true);
  });

  it("takes a file that cannot be split by any of its hunks", async () => {
    hunks["src/app.ts"] = of("src/app.ts", [KEEP, LOG], { splits: false });
    render(<Tab />);
    await userEvent.click(await screen.findByRole("checkbox", { name: "Commit hunk 1" }));
    expect(tick("src/app.ts").checked).toBe(false);
    expect(tick("hunk 2").checked).toBe(false);
  });

  it("leaves a new file named like a secret unticked, and says why", async () => {
    repos[0].files.push(file(".env", { status: "A", secret: true }));
    render(<Tab />);
    await waitFor(() => expect(tick(".env").checked).toBe(false));
    expect(within(tick(".env").closest("li")!).getByText("secret")).toBeTruthy();
    await userEvent.click(tick(".env"));
    await ready();
    await userEvent.click(button());
    expect(sent()[0].files.map((each) => each.path)).toContain(".env");
  });

  it("says why a commit was refused, keeps the message, and reads the changes again", async () => {
    commit.mockRejectedValueOnce(new Error("src/app.ts or the branch changed since you saw it"));
    render(<Tab />);
    const box = await screen.findByRole("textbox", { name: "Commit message" });
    await userEvent.clear(box);
    expect(button().disabled).toBe(true);
    await userEvent.type(box, "Mine");
    await ready();
    const reads = () => call.mock.calls.filter(([, path]) => path === `${CODE}/uncommitted`).length;
    const before = reads();
    await userEvent.click(button());
    expect((await screen.findByRole("alert")).textContent).toContain("changed since you saw it");
    expect((box as HTMLInputElement).value).toBe("Mine");
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it("commits with the keyboard", async () => {
    render(<Tab />);
    const box = await screen.findByRole("textbox", { name: "Commit message" });
    await ready();
    await userEvent.type(box, "{Control>}{Enter}{/Control}");
    expect(sent()).toHaveLength(1);
  });

  it("lists what is committed below, with its diff against the base", async () => {
    committed = [file("src/done.ts")];
    render(<Tab />);
    const done = await screen.findByRole("region", { name: "Committed" });
    expect(within(done).queryByRole("checkbox")).toBeNull();
    await userEvent.click(within(done).getByRole("button", { name: /src\/done\.ts/ }));
    expect(await screen.findByRole("button", { name: "Revert file" })).toBeTruthy();
    expect(call).toHaveBeenCalledWith("GET", `${CODE}/patch?path=src%2Fdone.ts`);
  });

  it("reverts a file from the diff's menu", async () => {
    render(<Tab />);
    await screen.findByRole("checkbox", { name: "Commit hunk 1" });
    await userEvent.click(screen.getByRole("button", { name: /^Split/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Revert file" }));
    expect(call).toHaveBeenCalledWith("POST", `${CODE}/revert`, { path: "src/app.ts" });
  });

  it("waits while an agent is at work", async () => {
    render(<Tab status="running" />);
    expect(await screen.findByRole("button", { name: "By file" })).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(call.mock.calls.some(([, path]) => path.endsWith("/uncommitted"))).toBe(false);
  });

  it("notices what the service commits just after the turn", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Tab />);
    await screen.findByRole("checkbox", { name: "Commit hunk 1" });
    const patches = () => call.mock.calls.filter(([, path]) => path.includes("uncommitted/patch")).length;
    const before = patches();
    await act(() => vi.advanceTimersByTimeAsync(FOLLOW_MS));
    expect(patches()).toBe(before);
    committed = repos[0].files;
    repos = [];
    call.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(FOLLOW_MS));
    expect(await screen.findByRole("button", { name: "By file" })).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("asks again for hunks that could not be read", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const good = hunks["src/app.ts"];
    delete hunks["src/app.ts"];
    render(<Tab />);
    expect((await screen.findByRole("alert")).textContent).toContain("no changes of this file");
    hunks["src/app.ts"] = good;
    await act(() => vi.advanceTimersByTimeAsync(FOLLOW_MS));
    expect(await screen.findByRole("checkbox", { name: "Commit hunk 3" })).toBeTruthy();
  });

  it("forgets a tick once its file is committed whole", async () => {
    repos = [{ name: null, files: [file(".env", { status: "A", secret: true })] }];
    hunks[".env"] = of(".env", [hunk(0, "+KEY=1")]);
    render(<Tab />);
    await userEvent.click(await screen.findByRole("checkbox", { name: "Commit .env" }));
    await ready();
    repos = [{ name: null, files: [file(".env", { status: "A", secret: true, version: "v2" })] }];
    await userEvent.click(button());
    await waitFor(() => expect(tick(".env").checked).toBe(false));
  });

  it("names a repository whose files no longer fit in the list", async () => {
    repos.push({ name: "docs", files: [], truncated: true });
    render(<Tab />);
    expect(await screen.findByRole("region", { name: "docs" })).toBeTruthy();
    expect(screen.getByText("Too many files to list these too.")).toBeTruthy();
  });

  it("shows the changes when what is not committed can't be read, and says why", async () => {
    const real = call.getMockImplementation()!;
    call.mockImplementation(async (method: string, path: string, body?: unknown) => {
      if (path.endsWith("/uncommitted")) throw new Error("git status: failed");
      return real(method, path, body);
    });
    render(<Tab />);
    expect((await screen.findByRole("alert")).textContent).toBe("git status: failed");
    expect(screen.getByRole("button", { name: "By file" })).toBeTruthy();
  });
});

describe("in a folder of several repositories", () => {
  beforeEach(() => {
    repos = [
      { name: "backend", files: [file("backend/api.ts")] },
      { name: "frontend", files: [file("frontend/src/page.tsx"), file("frontend/mock.ts")] },
    ];
    hunks = { "backend/api.ts": of("backend/api.ts", [KEEP]) };
  });

  it("makes a commit in each, and says where", async () => {
    render(<Tab git={false} />);
    const front = await screen.findByRole("region", { name: "frontend" });
    expect(within(front).getByRole("checkbox", { name: "Commit src/page.tsx" })).toBeTruthy();
    await userEvent.click(tick("mock.ts"));
    expect(screen.getByText("2 of 3 files · 2 repos")).toBeTruthy();
    await ready("Commit to both repos");
    await userEvent.click(button("Commit to both repos"));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent().map(({ files }) => files.map((each) => each.path))).toEqual([
      ["backend/api.ts"],
      ["frontend/src/page.tsx"],
    ]);
  });

  it("keeps two files of the same path in two repositories apart", async () => {
    repos = [
      { name: "backend", files: [file("backend/src/index.ts")] },
      { name: "frontend", files: [file("frontend/src/index.ts")] },
    ];
    hunks = {
      "backend/src/index.ts": of("backend/src/index.ts", [KEEP, LOG]),
      "frontend/src/index.ts": of("frontend/src/index.ts", [LAST]),
    };
    render(<Tab git={false} />);
    await userEvent.click(await screen.findByRole("checkbox", { name: "Commit hunk 2" }));
    const front = screen.getByRole("region", { name: "frontend" });
    expect((within(front).getByRole("checkbox") as HTMLInputElement).indeterminate).toBe(false);
    await userEvent.click(within(front).getByRole("button", { name: /index\.ts/ }));
    expect(await screen.findByRole("region", { name: "Hunk 1 of 1" })).toBeTruthy();
    await ready("Commit to both repos");
    await userEvent.click(button("Commit to both repos"));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent().flatMap(({ files }) => files)).toEqual([
      { path: "backend/src/index.ts", version: "v1 backend/src/index.ts", hunks: [0] },
      { path: "frontend/src/index.ts", version: "v1 frontend/src/index.ts" },
    ]);
  });

  it("names the repository that refused, after the first was committed", async () => {
    commit.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("git did not commit: lint"));
    render(<Tab git={false} />);
    await screen.findByRole("region", { name: "backend" });
    await ready("Commit to both repos");
    await userEvent.click(button("Commit to both repos"));
    expect((await screen.findByRole("alert")).textContent).toBe("frontend: git did not commit: lint");
    await userEvent.click(tick("api.ts"));
    expect(button("Commit to frontend")).toBeTruthy();
  });
});

it("knows two hunks with the same lines apart", () => {
  expect(new Set(hunkKeys([KEEP, KEEP, LOG])).size).toBe(3);
});
