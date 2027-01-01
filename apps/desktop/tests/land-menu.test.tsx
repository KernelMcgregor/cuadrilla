// @vitest-environment jsdom
// Land (chats/LandMenu.tsx, docs/design/46): the ways it offers and what each says, the base, and
// what it asks of the service.

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LandButton } from "../src/renderer/chats/LandMenu";
import { ShowConflictsContext } from "../src/renderer/layout/reveal";
import { waysOf, type LandOptions, type LandRepo } from "../src/renderer/chats/land";

const PATH = "/api/projects/my-app/chats/lead-1a2b";
const REPO: LandRepo = {
  name: "backend",
  branch: "orch/invoice-export",
  base: "main",
  branches: ["main", "next"],
  files: 2,
  added: 103,
  removed: 2,
  commits: 2,
  uncommitted: 0,
  pull_request: null,
  landed: null,
  blocked: null,
  head: "a".repeat(40),
  tip: "b".repeat(40),
  remote: "origin",
  host: "GitHub",
  pushes: true,
  unpushed: 0,
  moved: false,
  merge: null,
  push: null,
};
const FRONT: LandRepo = { ...REPO, name: "frontend", head: "c".repeat(40), tip: "d".repeat(40) };
const DRAFT = { number: 214, url: "", state: "open", draft: true, base: "main" };

let options: LandOptions;
let post: ReturnType<typeof vi.fn<(path: string, body: any) => Promise<unknown>>>;
const showPull = vi.fn();

const optionsOf = (repos: LandRepo[], more: Partial<LandOptions> = {}): LandOptions => ({
  ...{ title: "Invoice export", body: "Why.", repos, how: "pull_request", chosen: null },
  ...{ stack: [{ branch: "main", chat: null }], chats: [] },
  ...more,
});

beforeEach(() => {
  options = optionsOf([REPO, FRONT]);
  post = vi.fn(async () => ({ landed: [] }));
  showPull.mockClear();
  const call = vi.fn(async (method: string, path: string, body?: unknown) =>
    method === "GET" ? options : post(path, body),
  );
  window.openfleet = { agentd: { call } } as unknown as typeof window.openfleet;
});
afterEach(cleanup);

async function open() {
  render(<LandButton project="my-app" chatId="lead-1a2b" onShowPull={showPull} />);
  await userEvent.click(screen.getByRole("button", { name: "Land" }));
  const panel = within(screen.getByRole("dialog", { name: "Land this chat's work" }));
  await panel.findByRole("radiogroup");
  return panel;
}
const way = (repos: LandRepo[], name: "pull" | "merge" | "push") =>
  waysOf(repos).find((each) => each.way === name)!;

describe("the ways", () => {
  it("say what each does, and what git runs", () => {
    expect(way([REPO, FRONT], "merge")).toMatchObject({
      title: "Merge into main",
      detail: "git merge --no-ff orch/invoice-export → git push origin main",
      tag: null,
      act: "Merge 2 repos into main",
    });
    expect(way([REPO], "merge").about).toMatch(/^Merges invoice-export into main .+ and pushes main\. No pull request\.$/);
    expect(way([REPO], "push").detail).toBe("git push origin orch/invoice-export:main");
    expect(way([REPO], "pull")).toMatchObject({ title: "Open a pull request", act: "Open pull request…" });
  });

  it("say nothing of a push where there is no remote", () => {
    const local = { ...REPO, remote: null, host: null, pushes: false, blocked: "the repository has no remote" };
    expect(way([local], "merge").about).not.toContain("pushes");
    expect(way([local], "merge").detail).toBe("git merge --no-ff orch/invoice-export");
    expect(way([local], "pull")).toMatchObject({ tag: "not possible", about: "the repository has no remote" });
  });

  it("name your commits that go along, and the pull requests that close", () => {
    const repo = { ...REPO, unpushed: 2, pull_request: DRAFT };
    expect(way([repo], "merge").about).toContain("The draft closes as merged.");
    expect(way([repo], "merge").about).toContain("2 commits on main that you haven't pushed go along.");
    const elsewhere = { ...repo, pull_request: { ...DRAFT, base: "next" } };
    expect(way([elsewhere], "merge").about).not.toContain("closes");
  });

  it("say why one can't be done", () => {
    const moved = { ...REPO, moved: true, push: "main has commits that the chat's branch lacks" };
    expect(way([REPO, moved], "push").tag).toBe("not possible: main moved");
    expect(way([REPO, moved], "merge").tag).toBeNull();
    const guarded = { ...REPO, merge: "`main` is protected", push: "`main` is protected" };
    expect(way([REPO, guarded], "merge")).toMatchObject({ tag: "not possible", about: "`main` is protected" });
    expect(way([REPO, guarded], "push")).toMatchObject({ tag: "not possible", about: "`main` is protected" });
  });
});

describe("the menu", () => {
  it("merges every repository at the commits it showed, in one request", async () => {
    const panel = await open();
    await userEvent.click(panel.getByRole("radio", { name: "Merge into main" }));
    expect(panel.getByText(/backend and frontend both merge, in one go\./)).toBeTruthy();
    await userEvent.click(panel.getByRole("button", { name: "Merge 2 repos into main" }));
    expect(post).toHaveBeenCalledWith(`${PATH}/land`, {
      way: "merge",
      repos: [REPO, FRONT].map(({ name, base, tip, head }) => ({ name, base, tip, head })),
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Land" }));
  });

  it("merges the base into the chat's branch where they conflict, and shows the conflicts", async () => {
    const show = vi.fn();
    const conflicts = { conflicts: ["app/invoices.py", "app/csv.py"], merge: "conflicts" };
    options = optionsOf([{ ...REPO, ...conflicts }, FRONT]);
    render(
      <ShowConflictsContext.Provider value={show}>
        <LandButton project="my-app" chatId="lead-1a2b" />
      </ShowConflictsContext.Provider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Land" }));
    expect(await screen.findByText("main changed the same lines: 2 files conflict.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Resolve the conflicts" }));
    const { name, base, tip, head } = REPO;
    expect(post).toHaveBeenCalledWith(`${PATH}/merge`, { repos: [{ name, base, tip, head }] });
    await waitFor(() => expect(show).toHaveBeenCalledWith({ chat: "lead-1a2b" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts on the profile's way, and on another where that can't be", async () => {
    options = optionsOf([REPO], { how: "merge" });
    let panel = await open();
    expect(panel.getByRole("radio", { name: "Merge into main" })).toHaveProperty("checked", true);
    expect(panel.getByText("profile default").closest("label")?.textContent).toContain("Merge into main");
    cleanup();
    options = optionsOf([{ ...REPO, merge: "protected", push: "protected" }], { how: "merge" });
    panel = await open();
    expect(panel.getByRole("radio", { name: "Open a pull request" })).toHaveProperty("checked", true);
    expect(panel.getByRole("radio", { name: "Merge into main" })).toHaveProperty("disabled", true);
  });

  it("leaves out what landed, and says what is not committed", async () => {
    const landed = { base: "main", way: "merge", commit: "e".repeat(40) };
    options = optionsOf([{ ...REPO, commits: 0, landed }, { ...FRONT, uncommitted: 1 }]);
    const panel = await open();
    await userEvent.click(panel.getByRole("radio", { name: "Merge into main" }));
    expect(panel.getByText(/1 file isn’t committed and stays out/)).toBeTruthy();
    await userEvent.click(panel.getByRole("button", { name: "Merge into main" }));
    expect(post.mock.calls[0][1].repos).toEqual([
      { name: "frontend", base: "main", tip: FRONT.tip, head: FRONT.head },
    ]);
  });

  it("opens pull requests with their dialog, and marks drafts ready", async () => {
    let panel = await open();
    await userEvent.click(panel.getByRole("button", { name: "Open 2 pull requests…" }));
    expect(screen.getByRole("dialog", { name: "Open pull request" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Land this chat's work" })).toBeNull();
    cleanup();
    options = optionsOf([{ ...REPO, pull_request: DRAFT }, { ...FRONT, pull_request: { ...DRAFT, number: 87 } }]);
    panel = await open();
    expect(panel.getByText("backend #214 · frontend #87 exist as drafts: mark them ready")).toBeTruthy();
    await userEvent.click(panel.getByRole("button", { name: "Mark 2 ready" }));
    expect(post).toHaveBeenCalledWith(`${PATH}/pull-request-ready`, {});
  });

  it("changes the base, another chat's too, and shows the stack", async () => {
    options = optionsOf([REPO], { chats: [{ id: "seats", title: "Team seats", branch: "orch/billing-seats" }] });
    const panel = await open();
    post.mockResolvedValue({
      ...optionsOf([{ ...REPO, base: "orch/billing-seats" }], { chosen: "orch/billing-seats", chats: options.chats }),
      stack: [{ branch: "orch/billing-seats", chat: "Team seats" }, { branch: "main", chat: null }],
    });
    await userEvent.selectOptions(panel.getByLabelText("Base branch"), "orch/billing-seats");
    expect(post).toHaveBeenCalledWith(`${PATH}/land-base`, { branch: "orch/billing-seats" });
    expect(await panel.findByRole("radio", { name: "Merge into orch/billing-seats" })).toBeTruthy();
    expect(panel.getByText("on “Team seats”")).toBeTruthy();
    expect(panel.getByText("main", { selector: ".land-under code" })).toBeTruthy();
    await userEvent.selectOptions(panel.getByLabelText("Base branch"), "The chat’s own base");
    expect(post).toHaveBeenLastCalledWith(`${PATH}/land-base`, { branch: null });
  });

  it("offers no pull request that shows already", async () => {
    options = optionsOf([{ ...REPO, pull_request: { ...DRAFT, draft: false } }]);
    render(<LandButton project="my-app" chatId="lead-1a2b" />);
    await userEvent.click(screen.getByRole("button", { name: "Land" }));
    const pull = await screen.findByRole("radio", { name: "Open a pull request" });
    expect(pull).toHaveProperty("disabled", true);
    expect(document.getElementById(pull.getAttribute("aria-describedby")!)?.textContent).toContain("open already");
    expect(screen.getByRole("radio", { name: "Merge into main" })).toHaveProperty("checked", true);
  });

  it("says so when nothing is committed yet", async () => {
    options = optionsOf([{ ...REPO, commits: 0, uncommitted: 2 }]);
    render(<LandButton project="my-app" chatId="lead-1a2b" onShowPull={showPull} />);
    await userEvent.click(screen.getByRole("button", { name: "Land" }));
    expect(await screen.findByText(/^Nothing is committed yet/)).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says why it was refused, and reads it again", async () => {
    const panel = await open();
    await userEvent.click(panel.getByRole("radio", { name: "Merge into main" }));
    post.mockRejectedValue(new Error("`main` has moved since you looked"));
    options = optionsOf([{ ...REPO, tip: "f".repeat(40) }]);
    await userEvent.click(panel.getByRole("button", { name: "Merge 2 repos into main" }));
    expect((await panel.findByRole("alert")).textContent).toBe("main has moved since you looked");
    expect(panel.getByRole("button", { name: "Merge into main" })).toBeTruthy();
  });

  it("stays to say what is left to do", async () => {
    post.mockResolvedValue({ landed: [{ note: "`main` on this machine is behind: pull it" }] });
    const panel = await open();
    await userEvent.click(panel.getByRole("radio", { name: "Push to main" }));
    await userEvent.click(panel.getByRole("button", { name: "Push 2 repos to main" }));
    expect(await panel.findByText(/on this machine is behind: pull it/)).toBeTruthy();
    await userEvent.click(panel.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes with Escape and a click outside", async () => {
    await open();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Land" }));
    await userEvent.click(document.querySelector(".land-over")!);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
