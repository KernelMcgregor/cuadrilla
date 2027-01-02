// @vitest-environment jsdom
// Settings > Capabilities: Diagrams, from off to installed and back, and what it says without Node.

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SettingsDialog } from "../src/renderer/settings/SettingsDialog";
import { agent, live } from "./fixtures/live";
import { profile } from "./fixtures/profile";

const OFF = {
  on: false,
  installed: false,
  installing: false,
  error: null as string | null,
  works_with: ["Claude Code", "Codex", "OpenCode"],
  needs: "Node 18 or later on the PATH",
  node: { version: "22.11.0" as string | null, problem: null as string | null },
};
let diagrams: typeof OFF;
let plans: string;
let onPost: (body: unknown) => unknown;
const call = vi.fn(async (method: string, path: string, body?: unknown): Promise<unknown> => {
  if (path === "/api/automation") {
    if (method === "POST") plans = (body as { plan_diagrams: string }).plan_diagrams;
    return { ...profile("review"), plan_diagrams: { value: plans, source: "defaults" } };
  }
  if (path !== "/api/diagrams") return {};
  return method === "POST" ? onPost(body) : diagrams;
});
const posted = () => call.mock.calls.filter(([method]) => method === "POST").map(([, , body]) => body);

beforeEach(() => {
  diagrams = OFF;
  plans = "large";
  onPost = () => diagrams;
  call.mockClear();
  window.openfleet = {
    service: { status: async () => ({ state: "running" }), onStatus: () => () => {} },
    agentd: { call, current: async () => live([agent("lead-1a2b")]), onState: () => () => {} },
  } as unknown as typeof window.openfleet;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const open = async () => {
  const actions = { openWorkflows() {}, openSkills() {} };
  render(<SettingsDialog section="Capabilities" actions={actions} onClose={() => {}} />);
  return screen.findByRole<HTMLButtonElement>("switch", { name: "Diagrams" });
};
const says = () => document.querySelector(".capability-state")?.textContent;

it("is off at first, and says what it works with and needs", async () => {
  const toggle = await open();
  await waitFor(() => expect(toggle.disabled).toBe(false));
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(says()).toBe("Off");
  expect(screen.getByText("Claude Code, Codex and OpenCode")).toBeTruthy();
  expect(screen.getByText("found 22.11")).toBeTruthy();
});

it("shows the install until it is done, then turns off", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const toggle = await open();
  await waitFor(() => expect(toggle.disabled).toBe(false));
  onPost = () => (diagrams = { ...OFF, installing: true });
  await user.click(toggle);
  await waitFor(() => expect(says()).toBe("Installing…"));
  expect(screen.getByRole("status").textContent).toBe("Installing…");
  expect(toggle.disabled).toBe(true);

  diagrams = { ...OFF, on: true, installed: true };
  await act(() => vi.advanceTimersByTimeAsync(1000));
  await waitFor(() => expect(says()).toBe("Installed"));
  const reads = call.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(call.mock.calls.length).toBe(reads);

  onPost = () => (diagrams = OFF);
  await user.click(toggle);
  await waitFor(() => expect(says()).toBe("Off"));
  expect(posted()).toEqual([{ on: true }, { on: false }]);
});

it("says why it could not be installed, and can be tried again", async () => {
  diagrams = { ...OFF, error: "could not install Diagrams: the download is too large" };
  const toggle = await open();
  expect((await screen.findByRole("alert")).textContent).toBe(diagrams.error);
  await waitFor(() => expect(toggle.disabled).toBe(false));
});

it("can't be turned on without Node, and is ready once you come back with it", async () => {
  const problem = "needs Node 18 or later on the PATH";
  diagrams = { ...OFF, node: { version: null, problem } };
  const toggle = await open();
  expect(screen.getByText("not found")).toBeTruthy();
  expect(toggle.disabled).toBe(true);

  diagrams = { ...OFF, node: { version: "16.20.2", problem } };
  act(() => void window.dispatchEvent(new Event("focus")));
  expect(await screen.findByText("found 16.20")).toBeTruthy();
  expect(toggle.disabled).toBe(true);

  diagrams = OFF;
  act(() => void window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(toggle.disabled).toBe(false));
});

it("sets when the lead draws its plan, for every project", async () => {
  await open();
  const group = await screen.findByRole("group", { name: "Plan diagrams" });
  const pressed = () => within(group).getByRole("button", { pressed: true }).textContent;
  expect(pressed()).toBe("Large tasks");
  await waitFor(() => expect(within(group).getByRole<HTMLButtonElement>("button", { name: "Never" }).disabled).toBe(false));
  await userEvent.click(within(group).getByRole("button", { name: "Every time" }));
  expect(pressed()).toBe("Every time");
  expect(posted()).toEqual([{ plan_diagrams: "always" }]);
});

it("can still be turned off when Node is gone", async () => {
  diagrams = { ...OFF, on: true, node: { version: null, problem: "needs Node" } };
  const toggle = await open();
  await waitFor(() => expect(toggle.disabled).toBe(false));
  expect(says()).toBe("Not installed");
});
