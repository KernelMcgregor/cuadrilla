// @vitest-environment jsdom
// The automation profile: its page in Settings, its badge in the top bar, and its row in an open
// chat's composer.

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AutomationSettings } from "../src/renderer/automation/AutomationSettings";
import { ProfileBadge } from "../src/renderer/automation/ProfileBadge";
import { LeadModel } from "../src/renderer/session/LeadModel";
import { SettingsDialog } from "../src/renderer/settings/SettingsDialog";
import { agent, live } from "./fixtures/live";
import { profile } from "./fixtures/profile";

const PROJECT = "/api/automation?project=my-app";
const CHAT = `${PROJECT}&chat=lead-1a2b`;
/** What the service has, by path; a change is answered by `onPost`. */
let kept: Record<string, unknown>;
let onPost: (body: Record<string, unknown>) => void;
const call = vi.fn(async (method: string, path: string, body?: unknown): Promise<unknown> => {
  if (method === "POST") return onPost(body as Record<string, unknown>);
  return kept[path];
});
const posted = () => call.mock.calls.filter(([method]) => method === "POST").map((each) => each[2]);

beforeEach(() => {
  kept = { [PROJECT]: profile("review"), "/api/automation": profile("review") };
  onPost = () => {};
  call.mockClear();
  window.openfleet = {
    service: {
      status: async () => ({ state: "running" }),
      onStatus: () => () => {},
    },
    agentd: { call, current: async () => live([agent("lead-1a2b")]), onState: () => () => {} },
  } as unknown as typeof window.openfleet;
});
afterEach(cleanup);

const card = (name: string) => screen.findByRole("button", { name: new RegExp(`^${name}`) });
const row = (name: string) => within(screen.getByRole("group", { name }));
const pressed = (group: string) =>
  row(group)
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-pressed") === "true")
    .map((button) => button.textContent);

it("shows the preset and its dials in words", async () => {
  render(<AutomationSettings project="my-app" />);
  expect((await card("Review")).getAttribute("aria-pressed")).toBe("true");
  expect(pressed("Agents may")).toEqual(["Edit and safe commands"]);
  expect(pressed("Plan first")).toEqual(["Large tasks"]);
  expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
  expect(pressed("Pull request")).toEqual(["Draft when done"]);
  expect(pressed("Tries before asking you")).toEqual(["3"]);
  const checks = within(screen.getByRole("list", { name: "Done means" })).getAllByRole("listitem");
  expect(checks.map((each) => each.textContent)).toEqual(["Tests", "Lint", "Review agent"]);
});

it("says under each row's name what it does", async () => {
  kept[PROJECT] = profile("review", { land: "pull_request" });
  render(<AutomationSettings project="my-app" />);
  await card("Review");
  const rows = screen.getAllByRole("heading", { level: 3 });
  expect(rows).toHaveLength(10);
  for (const name of rows) {
    expect(name.nextElementSibling?.textContent, name.textContent ?? "").toMatch(/^[A-Z].+\.$/);
  }
});

it("says that it loads, then why it could not", async () => {
  let fail = (_: Error) => {};
  call.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
  render(<AutomationSettings project="my-app" />);
  expect(screen.getByText("Loading the profile…")).toBeTruthy();
  fail(new Error("the service did not answer"));
  expect((await screen.findByRole("alert")).textContent).toBe("the service did not answer");
  expect(screen.queryByText("Loading the profile…")).toBeNull();
});

it("picks a preset for the project, and the badge follows", async () => {
  onPost = () => (kept[PROJECT] = profile("hands-on"));
  const open = vi.fn();
  render(
    <>
      <ProfileBadge project="my-app" starts={0} onOpen={open} />
      <AutomationSettings project="my-app" />
    </>,
  );
  await screen.findByRole("button", { name: "Automation: Review" });
  await userEvent.click(await card("Hands-on"));
  expect(posted()).toEqual([{ project: "my-app", preset: "hands-on" }]);
  await userEvent.click(await screen.findByRole("button", { name: "Automation: Hands-on" }));
  expect(open).toHaveBeenCalled();
});

it("is Custom once a dial changes, on the card it is based on", async () => {
  onPost = () => (kept[PROJECT] = profile("review", { commit: "you" }));
  render(<AutomationSettings project="my-app" />);
  await card("Review");
  await userEvent.click(row("Commit").getByRole("button", { name: "You choose" }));
  expect(posted()).toEqual([{ project: "my-app", dials: { commit: "you" } }]);
  await waitFor(async () => expect((await card("Review")).textContent).toContain("Custom"));
  expect(pressed("Profile")).toEqual([]);
});

it("goes back to what is kept when the service refuses a change, and says why", async () => {
  onPost = () => {
    throw new Error("the database is locked");
  };
  render(<AutomationSettings project="my-app" />);
  await card("Review");
  await userEvent.click(screen.getByRole("switch"));
  expect((await screen.findByRole("alert")).textContent).toBe("the database is locked");
  await waitFor(() => expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false"));
});

it("adds and removes the checks of done, never the last one", async () => {
  kept[PROJECT] = profile("hands-on");
  onPost = ({ dials }) => (kept[PROJECT] = profile("hands-on", dials as Record<string, unknown>));
  render(<AutomationSettings project="my-app" />);
  await card("Hands-on");
  expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Add a check" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Tests" }));
  await userEvent.click(await screen.findByRole("button", { name: "Remove Your OK" }));
  expect(posted()).toEqual([
    { project: "my-app", dials: { done_means: ["owner", "tests"] } },
    { project: "my-app", dials: { done_means: ["tests"] } },
  ]);
});

it("lists the branches to merge into only where it merges", async () => {
  render(<AutomationSettings project="my-app" />);
  await card("Review");
  expect(screen.queryByLabelText("Branch to merge into")).toBeNull();
  cleanup();

  kept[PROJECT] = profile("autopilot", {}, { branches: ["next"] });
  render(<AutomationSettings project="my-app" />);
  await userEvent.type(await screen.findByLabelText("Branch to merge into"), "develop{Enter}");
  await userEvent.click(screen.getByRole("button", { name: "Remove next" }));
  expect(posted()[0]).toEqual({ project: "my-app", merge_branches: ["next", "develop"] });
});

it("says that overnight mode holds a dial, which can't be changed meanwhile", async () => {
  kept[PROJECT] = profile("review", {}, { overnight: true });
  render(<AutomationSettings project="my-app" />);
  expect(await screen.findByText("Set by overnight mode")).toBeTruthy();
  expect(row("Plan first").getByRole<HTMLButtonElement>("button", { name: "Always" }).disabled).toBe(true);
  expect(row("Commit").getByRole<HTMLButtonElement>("button", { name: "Each step" }).disabled).toBe(false);
});

it("shows what a skill sets with its line, and lets the profile win", async () => {
  const release = (profile_wins: boolean) => ({
    dial: "pull_request",
    value: "ready",
    skill: "release",
    file: ".claude/skills/release/SKILL.md",
    line: "When the tests pass, open a pull request into next.",
    profile_wins,
  });
  kept[PROJECT] = profile("hands-on", {}, { conflicts: [release(false)] });
  onPost = ({ profile_wins }) => {
    const { on } = profile_wins as { on: boolean };
    kept[PROJECT] = profile("hands-on", {}, { conflicts: [release(on)] });
  };
  render(<AutomationSettings project="my-app" />);
  expect(await screen.findByText("Set by skill: release")).toBeTruthy();
  expect(screen.getByText(release(false).line)).toBeTruthy();
  expect(pressed("Pull request")).toEqual(["Ready when checks pass"]);
  const click = () => row("Pull request").getByRole<HTMLButtonElement>("button", { name: "You click" });
  expect(click().disabled).toBe(true);
  expect(row("Commit").getByRole<HTMLButtonElement>("button", { name: "Each step" }).disabled).toBe(false);

  await userEvent.click(screen.getByRole("switch", { name: /profile wins over the release skill/ }));
  expect(posted()).toEqual([
    {
      project: "my-app",
      profile_wins: { dial: "pull_request", file: release(true).file, on: true },
    },
  ]);
  await waitFor(() => expect(pressed("Pull request")).toEqual(["You click"]));
  expect(click().disabled).toBe(false);
  expect(screen.queryByText("Set by skill: release")).toBeNull();
  expect(screen.getByText(release(true).line)).toBeTruthy();
});

it("has the project's page and your defaults in Settings, and Escape closes only a menu", async () => {
  const close = vi.fn();
  render(<SettingsDialog section="Automation" actions={{ openWorkflows() {}, openSkills() {} }} onClose={close} />);
  await card("Review");
  expect(screen.getByRole("heading", { name: "my-app" })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Add a check" }));
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(close).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Automation defaults" }));
  await userEvent.click(await card("Autopilot"));
  expect(posted()).toEqual([{ preset: "autopilot" }]);
});

it("changes an open chat's profile, and goes back to the project's", async () => {
  kept[CHAT] = profile("review");
  onPost = ({ preset }) => (kept[CHAT] = profile((preset as "autopilot" | null) ?? "review"));
  const state = live([agent("lead-1a2b")]);
  render(<LeadModel agent={state.projects[0].agents[0]} state={state} starts={0} />);
  const pick = async (name: string) => {
    await userEvent.click(await screen.findByRole("button", { name: /^Profile/ }));
    await userEvent.click(screen.getByRole("menuitemradio", { name }));
  };
  await userEvent.click(await screen.findByRole("button", { name: /^Runs with: / }));
  await pick("Autopilot");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /^Profile/ }).textContent).toContain("Autopilot"),
  );
  await pick("Review");
  expect(posted()).toEqual([
    { project: "my-app", chat: "lead-1a2b", preset: "autopilot" },
    { project: "my-app", chat: "lead-1a2b", preset: null },
  ]);
});

const RELEASE = {
  dial: "pull_request",
  value: "ready",
  skill: "release",
  file: ".claude/skills/release/SKILL.md",
  line: "When the tests pass, open a pull request.",
};

it("shows a conflict that only the chat has, and lets the profile win from there", async () => {
  const chats = (profile_wins: boolean) =>
    profile("hands-on", {}, { conflicts: [{ ...RELEASE, profile_wins }] });
  kept[PROJECT] = profile("autopilot");
  kept[CHAT] = chats(false);
  onPost = ({ profile_wins }) => (kept[CHAT] = chats((profile_wins as { on: boolean }).on));
  const state = live([agent("lead-1a2b")]);
  render(<LeadModel agent={state.projects[0].agents[0]} state={state} starts={0} />);
  await userEvent.click(await screen.findByRole("button", { name: /^Runs with: / }));
  expect(screen.getByText(RELEASE.line)).toBeTruthy();
  const wins = () => screen.getByRole("switch", { name: /^Pull request: profile wins over the release skill/ });
  expect(wins().getAttribute("aria-checked")).toBe("false");
  await userEvent.click(wins());
  // The project keeps the switch, so the change names no chat.
  expect(posted()).toEqual([
    { project: "my-app", profile_wins: { dial: "pull_request", file: RELEASE.file, on: true } },
  ]);
  await waitFor(() => expect(wins().getAttribute("aria-checked")).toBe("true"));

  onPost = () => {
    throw new Error("the service did not answer");
  };
  await userEvent.click(wins());
  expect((await screen.findByRole("alert")).textContent).toBe("the service did not answer");
  expect(wins().getAttribute("aria-checked")).toBe("true");
});

it("leaves the conflicts of a chat that follows its project to the project's page", async () => {
  const conflicts = [{ ...RELEASE, profile_wins: false }];
  kept[PROJECT] = profile("hands-on", {}, { conflicts });
  kept[CHAT] = profile("hands-on", {}, { conflicts, own: false });
  const state = live([agent("lead-1a2b")]);
  render(<LeadModel agent={state.projects[0].agents[0]} state={state} starts={0} />);
  await userEvent.click(await screen.findByRole("button", { name: /^Runs with: / }));
  await screen.findByRole("button", { name: /^Profile/ });
  expect(screen.queryByText(RELEASE.line)).toBeNull();
});
