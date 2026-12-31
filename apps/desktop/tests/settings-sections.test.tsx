// @vitest-environment jsdom
// Settings > General, Notifications, Chats and Advanced: what each sends, and what it shows until
// the live state has it.

import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ChatsSettings } from "../src/renderer/settings/ChatsSettings";
import { SettingsDialog } from "../src/renderer/settings/SettingsDialog";
import { NotificationSettings } from "../src/renderer/settings/GeneralSettings";
import { GitSettings } from "../src/renderer/settings/GitSettings";
import { agent, live } from "./fixtures/live";

const call = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({}));
const saveSettings = vi.fn(async (_settings: unknown) => {});
let settings: Record<string, unknown>;
let push: (state: unknown) => void;
const state = () => ({ ...live([agent("lead-1a2b")]), settings });

beforeEach(() => {
  settings = { global: { done_after_days: 30 }, projects: {} };
  call.mockReset().mockResolvedValue({});
  saveSettings.mockReset();
  window.openfleet = {
    service: {
      status: async () => ({ state: "running", port: 8790, version: "0.1.0", owned: true, pid: 1, error: null }),
      onStatus: () => () => {},
    },
    issues: {
      settings: async () => ({ github: { on: true, agentsWrite: false }, columns: ["Todo"] }),
      saveSettings,
    },
    agentd: {
      call,
      current: async () => state(),
      onState: (listener: typeof push) => {
        push = listener;
        return () => {};
      },
    },
  } as unknown as typeof window.openfleet;
});
afterEach(cleanup);

const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");

it("turns a switch of yours, and shows it at once", async () => {
  render(<NotificationSettings />);
  await vi.waitFor(() => expect(pressed("On")).toBe("true"));
  await userEvent.click(screen.getByRole("button", { name: "Off" }));
  expect(call).toHaveBeenCalledWith("POST", "/api/settings/switch", {
    key: "desktop_notifications",
    on: false,
  });
  expect(pressed("Off")).toBe("true");
});

it("goes back when the service refuses, and says why", async () => {
  render(<NotificationSettings />);
  await vi.waitFor(() => expect(pressed("On")).toBe("true"));
  call.mockRejectedValue(new Error("the database is locked"));
  await userEvent.click(screen.getByRole("button", { name: "Off" }));
  expect((await screen.findByRole("alert")).textContent).toBe("the database is locked");
  expect(pressed("On")).toBe("true");
});

it("sets the folder's own days, keeps its models, and goes back to yours", async () => {
  const project = live([agent("lead-1a2b")]).projects[0].name;
  const lead = { claude: { model: "opus" } };
  settings.projects = { [project]: { lead, done_after_days: 5 } };
  render(<ChatsSettings />);
  const done = await screen.findByLabelText<HTMLSelectElement>("Move to Done");
  // A value set on the command line is still there to pick.
  await vi.waitFor(() => expect(done.selectedOptions[0].text).toBe("After 5 days"));
  expect(done.options[0].text).toBe("Default (after 30 days)");

  await userEvent.selectOptions(done, "Never");
  expect(call).toHaveBeenLastCalledWith("POST", "/api/settings", {
    project,
    data: { lead, done_after_days: 0 },
  });
  settings.projects = { [project]: { lead, done_after_days: 0 } };
  act(() => push(state()));
  await userEvent.selectOptions(done, "");
  expect(call).toHaveBeenLastCalledWith("POST", "/api/settings", {
    project,
    data: { lead, done_after_days: null },
  });
});

it("shows attribution off until it is stored as on, and turns it on", async () => {
  render(<GitSettings />);
  const row = within(screen.getByRole("group", { name: "Attribution" }));
  const on = row.getByRole("button", { name: "On" });
  await vi.waitFor(() =>
    expect(row.getByRole("button", { name: "Off" }).getAttribute("aria-pressed")).toBe("true"),
  );
  await userEvent.click(on);
  expect(call).toHaveBeenCalledWith("POST", "/api/settings/switch", { key: "attribution", on: true });
  settings.global = { attribution: true };
  act(() => push(state()));
  expect(on.getAttribute("aria-pressed")).toBe("true");
});

it("lets agents change GitHub's issues, and keeps the board's columns", async () => {
  render(<GitSettings />);
  const row = within(screen.getByRole("group", { name: "GitHub issues" }));
  const off = row.getByRole("button", { name: "Off" });
  await vi.waitFor(() => expect(off.getAttribute("aria-pressed")).toBe("true"));
  await userEvent.click(row.getByRole("button", { name: "On" }));
  await vi.waitFor(() =>
    expect(saveSettings).toHaveBeenCalledWith({
      github: { on: true, agentsWrite: true },
      columns: ["Todo"],
    }),
  );
});

it("waits for the service instead of showing settings nobody has read", async () => {
  window.openfleet.agentd.current = async () => null;
  render(<SettingsDialog section="Chats" actions={{ openWorkflows() {}, openSkills() {} }} onClose={() => {}} />);
  expect(await screen.findByText("Waiting for the service.")).toBeTruthy();
  expect(screen.queryByLabelText("Move to Done")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Keyboard" }));
  expect(screen.getByText("New chat")).toBeTruthy();
});
