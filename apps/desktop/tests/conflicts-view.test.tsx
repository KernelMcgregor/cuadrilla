// @vitest-environment jsdom
// The Conflicts view (docs/design/47): what it shows of each file, what it asks of Git, and the
// agent that resolves a chat's.

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConflictedFileResult, ConflictState } from "../src/main/conflicts";
import type { SyncResult } from "../src/main/source";
import { doing, leftIn, type Resolution, type Unfinished } from "../src/renderer/conflicts/conflicts";
import { ConflictsView } from "../src/renderer/conflicts/ConflictsView";
import { Merging } from "../src/renderer/conflicts/Merging";
import { noGit } from "./fixtures/git";

vi.mock("../src/renderer/source/monaco", () => ({
  createDiff: () => ({ show: () => [], split: () => {}, dark: () => {}, dispose: () => {} }),
}));

const ok = () => vi.fn(async (..._args: unknown[]): Promise<SyncResult> => ({ ok: true }));
const about = { yours: "Add the export", theirs: "Rename workspace to team" };
const file = (path: string, left: number, total = left, resolved = false) => ({ path, left, total, resolved });
const merge = (...files: ConflictState["files"]): ConflictState => ({
  operation: "merge",
  yours: "orch/invoice-export",
  theirs: "main",
  files,
});
const back = (...files: ConflictState["files"]): Unfinished => ({ place: { repo: "backend", chat: "lead" }, state: merge(...files) });
const TEXT: ConflictedFileResult = {
  kind: "text",
  about,
  conflicts: [
    { yours: "ours 1\n", theirs: "theirs 1\n", result: null },
    { yours: "ours 2\n", theirs: "theirs 2\n", result: null },
  ],
};

let git: ReturnType<typeof noGit>;
let shown: ConflictedFileResult;
const call = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({}));

beforeEach(() => {
  call.mockClear();
  shown = TEXT;
  git = {
    ...noGit(),
    conflictedFile: vi.fn(async () => shown),
    ...{ chooseConflict: ok(), keepSide: ok(), resolveFile: ok(), reopenConflicts: ok(), finishMerge: ok(), abortMerge: ok() },
  };
  window.openfleet = {
    git,
    agentd: { call, onState: () => () => {}, current: async () => null },
    service: { onStatus: () => () => {}, status: async () => ({ state: "running" }) },
  } as unknown as typeof window.openfleet;
});
afterEach(cleanup);

const view = (all: Unfinished[], more: Partial<Parameters<typeof ConflictsView>[0]> = {}) => (
  <ConflictsView all={all} state={null} project="my-app" chat="lead" {...more} />
);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const off = (name: string | RegExp) => (button(name) as HTMLButtonElement).disabled;

it("counts what is left, and says what is going on", () => {
  const all = [back(file("a.py", 1, 2), file("b.py", 0, 0, true)), { place: { repo: "frontend" }, state: merge(file("c.ts", 1)) }];
  expect(leftIn(all)).toBe(2);
  expect(doing(all)).toBe("Merging main");
  expect(doing([{ place: {}, state: { ...merge(), operation: null } }])).toBeNull();
});

describe("a conflict", () => {
  it("shows both sides, and saves the one you keep", async () => {
    render(view([back(file("app/invoices.py", 2))]));
    expect(await screen.findByText("ours 1")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Theirs" })).getByText("main · Rename workspace to team")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    await userEvent.click(button("Next ›"));
    await userEvent.click(button("Keep both"));
    expect(git.chooseConflict).toHaveBeenCalledWith("app/invoices.py", 1, "ours 2\ntheirs 2\n", { yours: "ours 2\n", theirs: "theirs 2\n" }, "backend", "lead");
    expect(off("Mark this file resolved")).toBe(true);
    expect(off("Finish the merge")).toBe(true);
  });

  it("saves an edited result as you leave its box, before the button you press", async () => {
    shown = { ...TEXT, conflicts: [{ yours: "ours\n", theirs: "theirs\n", result: "ours\n" }] };
    const order: string[] = [];
    vi.mocked(git.chooseConflict).mockImplementation(async (_path, _index, result) => {
      await new Promise((done) => setTimeout(done, 20));
      order.push(`choose ${result}`);
      return { ok: true };
    });
    vi.mocked(git.resolveFile).mockImplementation(async () => (order.push("resolve"), { ok: true }));
    render(view([back(file("a.py", 0, 1))]));
    const box = await screen.findByRole("textbox", { name: "Result" });
    expect(button("Keep yours").getAttribute("aria-pressed")).toBe("true");
    await userEvent.type(box, " and more");
    expect(screen.getByText("what will be committed: yours, edited")).toBeTruthy();
    await userEvent.click(button("Mark this file resolved"));
    await waitFor(() => expect(order).toEqual(["choose ours and more", "resolve"]));
  });

  it("does not save the edit when you pick a side in its place", async () => {
    shown = { ...TEXT, conflicts: [{ yours: "ours\n", theirs: "theirs\n", result: "ours\n" }] };
    render(view([back(file("a.py", 0, 1))]));
    await userEvent.type(await screen.findByRole("textbox", { name: "Result" }), "x");
    await userEvent.click(button("Keep theirs"));
    expect(vi.mocked(git.chooseConflict).mock.calls.map((args) => args[2])).toEqual(["theirs\n"]);
  });

  it("says why a choice was refused", async () => {
    vi.mocked(git.chooseConflict).mockResolvedValue({ ok: false, error: "The file has changed since" });
    render(view([back(file("a.py", 2))]));
    await userEvent.click(await screen.findByRole("button", { name: "Keep yours" }));
    expect((await screen.findByRole("alert")).textContent).toContain("has changed since");
  });
});

it("takes a file that one side deleted whole", async () => {
  shown = { kind: "whole", missing: "theirs", about };
  render(view([back(file("a.py", 1))]));
  expect(await screen.findByText("main deleted this file.")).toBeTruthy();
  await userEvent.click(button("Keep theirs"));
  expect(git.keepSide).toHaveBeenCalledWith("a.py", "theirs", "backend", "lead");
});

it("finishes in every repository once all are resolved, and tells the service", async () => {
  const front: Unfinished = { place: { repo: "frontend", chat: "lead" }, state: merge(file("c.ts", 0, 0, true)) };
  render(view([back(file("a.py", 0, 0, true)), front]));
  expect(screen.getByText("Every file is resolved")).toBeTruthy();
  await userEvent.click(button("Finish the merge"));
  expect(vi.mocked(git.finishMerge).mock.calls).toEqual([["backend", "lead"], ["frontend", "lead"]]);
  await waitFor(() => expect(call).toHaveBeenCalledWith("POST", "/api/projects/my-app/chats/lead/merge-over", {}));
});

describe("an agent", () => {
  const done: Resolution = { agent: "w", working: false, failed: null, files: [{ repo: "backend", path: "a.py" }, { repo: "frontend", path: "c.ts" }] };

  it("is asked, and nothing can be changed while it works", async () => {
    const all = [back(file("a.py", 2))];
    const onAgent = vi.fn();
    const { rerender } = render(view(all));
    await userEvent.click(button("Let an agent resolve them"));
    expect(call).toHaveBeenCalledWith("POST", "/api/projects/my-app/chats/lead/conflicts", {});
    rerender(view(all, { resolution: { ...done, working: true }, onAgent }));
    expect(await screen.findByText("An agent is resolving them.")).toBeTruthy();
    expect(off("Keep yours")).toBe(true);
    await userEvent.click(button("See what it does"));
    expect(onAgent).toHaveBeenCalledWith("w");
  });

  it("leaves its files to review, or to undo", async () => {
    shown = { kind: "text", about, conflicts: [] };
    render(view([back(file("a.py", 0, 0))], { resolution: done }));
    expect(screen.getByText("An agent resolved them.")).toBeTruthy();
    expect(screen.getByText("to review")).toBeTruthy();
    expect(await screen.findByRole("region", { name: "Diff of a.py" })).toBeTruthy();
    expect(off("Finish the merge")).toBe(true);
    expect(off("Mark this file resolved")).toBe(false);
    await userEvent.click(button("Undo what it did"));
    expect(git.reopenConflicts).toHaveBeenCalledWith(["a.py"], "backend", "lead");
  });

  it("is not offered for your own checkout", () => {
    render(view([{ place: {}, state: merge(file("a.py", 2)) }], { chat: undefined }));
    expect(screen.queryByRole("button", { name: "Let an agent resolve them" })).toBeNull();
  });
});

it("has a line in Source control, with the way to abort", async () => {
  git.conflicts = async () => merge(file("a.py", 2));
  const onOpen = vi.fn();
  render(<Merging place={{}} working={false} onOpen={onOpen} />);
  expect(await screen.findByText(/Merging main · 2 left/)).toBeTruthy();
  await userEvent.click(button("Resolve"));
  expect(onOpen).toHaveBeenCalled();
  await userEvent.click(button("Abort the merge"));
  expect(git.abortMerge).not.toHaveBeenCalled();
  await userEvent.click(within(screen.getByRole("dialog", { name: "Abort the merge?" })).getByRole("button", { name: "Abort" }));
  expect(git.abortMerge).toHaveBeenCalled();
});
