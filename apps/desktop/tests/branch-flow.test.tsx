// @vitest-environment jsdom
// The branch flow: its page in Settings, and Release in the top bar.

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { BranchFlowSettings } from "../src/renderer/flow/BranchFlowSettings";
import type { BranchFlow, Choice, RepoFlow } from "../src/renderer/flow/flow";
import { ReleaseButton } from "../src/renderer/flow/ReleaseButton";
import { SettingsDialog } from "../src/renderer/settings/SettingsDialog";
import { agent, live } from "./fixtures/live";

const PATH = "/api/projects/my-app/branch-flow";
const chosen = (branch: string, more: Partial<Choice> = {}): Choice => ({
  branch,
  source: "default",
  skill: null,
  ...more,
});
const repo = (name: string | null, work: string, more: Partial<RepoFlow> = {}): RepoFlow => ({
  name,
  work: chosen(work, { source: work === "main" ? "default" : "you" }),
  release: chosen("main"),
  branches: ["main", ...(work === "main" ? [] : [work])],
  lacks: null,
  ahead: 0,
  unpushed: 0,
  ...more,
});
let flow: BranchFlow;
let onPost: (path: string, body: Record<string, unknown>) => unknown;
const call = vi.fn(async (method: string, path: string, body?: unknown): Promise<unknown> => {
  if (method === "POST") return onPost(path, body as Record<string, unknown>);
  return path === PATH ? flow : null;
});
const posted = () =>
  call.mock.calls.filter(([method]) => method === "POST").map(([, path, body]) => [path, body]);

beforeEach(() => {
  flow = {
    repos: [
      repo("backend", "develop"),
      repo("frontend", "develop"),
      repo("admin", "main", { lacks: "develop" }),
    ],
    release_button: true,
    prefix: "orch/",
    prefixes: ["orch/", "feature/"],
    protected: ["main"],
  };
  onPost = () => ({});
  call.mockClear();
  window.openfleet = {
    service: { status: async () => ({ state: "running" }), onStatus: () => () => {} },
    agentd: { call, current: async () => live([agent("lead-1a2b")]), onState: () => () => {} },
  } as unknown as typeof window.openfleet;
});
afterEach(cleanup);

const page = async () => {
  render(<BranchFlowSettings project="my-app" />);
  await screen.findByRole("table");
};

it("is a section of the project's in Settings", async () => {
  const actions = { openWorkflows: () => {}, openSkills: () => {} };
  render(<SettingsDialog section="Branch flow" actions={actions} onClose={() => {}} />);
  expect(await screen.findByRole("columnheader", { name: "Work branch" })).toBeTruthy();
});

it("shows the flow, each repository's branches, and why one has no work branch", async () => {
  await page();
  const steps = within(screen.getByRole("list", { name: "The flow" })).getAllByRole("listitem");
  expect(steps.map((each) => each.textContent)).toEqual(["a chat's branch", "develop", "main"]);
  const rows = screen.getAllByRole("row").slice(1);
  expect(rows.map((each) => within(each).getByRole("rowheader").textContent)).toEqual([
    "backend",
    "frontend",
    "admin",
  ]);
  expect(rows[2].textContent).toContain("no develop: lands straight into main");
  expect(screen.getByText("agents and quick actions never push here")).toBeTruthy();
});

it("chooses a branch for one repository, and takes it back", async () => {
  await page();
  await userEvent.click(screen.getByRole("button", { name: /Work branch of backend/ }));
  await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "main" }));
  await userEvent.click(screen.getByRole("button", { name: /Work branch of backend/ }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Use the default" }));
  expect(posted()).toEqual([
    [PATH, { repo: "backend", work: "main" }],
    [PATH, { repo: "backend", work: null }],
  ]);
});

it("turns the Release button off and names the chats' branches", async () => {
  await page();
  await userEvent.click(screen.getByRole("switch", { name: "Show a Release button" }));
  await userEvent.click(screen.getByRole("button", { name: "feature/<title>" }));
  expect(posted()).toEqual([
    [PATH, { release_button: false }],
    [PATH, { prefix: "feature/" }],
  ]);
});

it("says why a change was refused", async () => {
  onPost = () => {
    throw new Error("there is a branch `feature`");
  };
  await page();
  await userEvent.click(screen.getByRole("button", { name: "feature/<title>" }));
  expect((await screen.findByRole("alert")).textContent).toBe("there is a branch `feature`");
});

it("shows what a skill sets, and lets the profile win", async () => {
  const skill = { skill: "ship", file: "a/SKILL.md", line: "Branch from next.", branch: "next" };
  flow.repos = [repo(null, "next", { work: chosen("next", { source: "skill", skill }) })];
  await page();
  expect(screen.getByText("Set by skill")).toBeTruthy();
  const pick = screen.getByRole("button", { name: /Work branch of my-app/ });
  expect((pick as HTMLButtonElement).disabled).toBe(true);
  await userEvent.click(
    screen.getByRole("switch", { name: "Work branch: profile wins over the ship skill" }),
  );
  expect(posted()).toEqual([
    [
      "/api/automation",
      { project: "my-app", profile_wins: { dial: "work_branch", file: "a/SKILL.md", on: true } },
    ],
  ]);
});

it("offers Release only while there is something to release, and not when it is off", async () => {
  const { rerender } = render(<ReleaseButton project="my-app" starts={0} />);
  await waitFor(() => expect(call).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("button", { name: "Release" })).toBeNull();
  flow = { ...flow, repos: [repo("backend", "develop", { ahead: 2 })] };
  rerender(<ReleaseButton project="my-app" starts={1} />);
  expect(await screen.findByRole("button", { name: "Release" })).toBeTruthy();
  flow = { ...flow, release_button: false };
  rerender(<ReleaseButton project="my-app" starts={2} />);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Release" })).toBeNull());
});

it("says what it releases, opens the pull requests, and says what came of each", async () => {
  flow.repos = [
    repo("backend", "develop", { ahead: 2 }),
    repo("frontend", "develop", { ahead: 1, unpushed: 3 }),
    repo("admin", "main"),
  ];
  const made = { work: "develop", release: "main", commits: 1, opened: true };
  onPost = () => ({
    repos: [
      { ...made, name: "backend", url: "https://github.com/example/backend/pull/7", number: 7, error: null },
      { ...made, name: "frontend", url: null, number: null, opened: false, error: "gh is not signed in" },
    ],
  });
  render(<ReleaseButton project="my-app" starts={0} />);
  await userEvent.click(await screen.findByRole("button", { name: "Release" }));
  const dialog = within(screen.getByRole("dialog", { name: "Release" }));
  const rows = dialog.getAllByRole("listitem").map((each) => each.textContent);
  expect(rows[0]).toBe("backend develop into main, 2 commits");
  expect(rows[1]).toContain("3 commits on develop not pushed: not in this release");
  expect(posted()).toEqual([]); // it asks first
  await userEvent.click(dialog.getByRole("button", { name: "Open 2 pull requests" }));
  expect((await dialog.findByRole("link", { name: "#7" })).getAttribute("href")).toContain("/pull/7");
  expect(dialog.getByRole("alert").textContent).toBe("gh is not signed in");
  expect(posted()).toEqual([["/api/projects/my-app/release", {}]]);
});
