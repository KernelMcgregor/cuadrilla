// @vitest-environment jsdom
// Settings > Run commands: what was found is confirmed or edited, and kept only with the button.

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { RunCommandSettings } from "../src/renderer/runs/RunCommandSettings";
import type { RunCommand } from "../src/renderer/runs/runs";
import { SettingsDialog } from "../src/renderer/settings/SettingsDialog";
import { agent, live } from "./fixtures/live";

const PATH = "/api/projects/my-app/run-commands";
const command = (repo: string, line = "pnpm dev", port: number | null = null): RunCommand => ({
  repo,
  name: repo || "my-app",
  command: line,
  port,
});
let kept: { confirmed: boolean; commands: RunCommand[]; detected: RunCommand[]; repos: string[] };
const call = vi.fn(async (method: string, _path: string, body?: unknown): Promise<unknown> => {
  if (method === "POST") {
    const { commands } = body as { commands: RunCommand[] | null };
    kept = { ...kept, confirmed: commands !== null, commands: commands ?? kept.detected };
  }
  return kept;
});
const posted = () =>
  call.mock.calls.filter(([method]) => method === "POST").map(([, path, body]) => [path, body]);

beforeEach(() => {
  const commands = [command("backend", "uv run app"), command("frontend")];
  const compose = { ...command("", "docker compose up"), name: "my-app" };
  kept = { confirmed: false, commands, detected: [compose, ...commands], repos: ["", "backend", "frontend"] };
  call.mockClear();
  window.openfleet = {
    service: { status: async () => ({ state: "running" }), onStatus: () => () => {} },
    agentd: { call, current: async () => live([agent("lead-1a2b")]), onState: () => () => {} },
  } as unknown as typeof window.openfleet;
});
afterEach(cleanup);

const show = async () => {
  render(<RunCommandSettings project="my-app" />);
  await screen.findByRole("table");
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

it("confirms what was found as it is", async () => {
  await show();
  await userEvent.click(button("Confirm"));
  expect(posted()).toEqual([[PATH, { commands: kept.commands }]]);
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Save" })).disabled).toBe(true);
});

it("saves an edit with the button only", async () => {
  kept.confirmed = true;
  await show();
  const line = screen.getByRole("textbox", { name: "Command of backend" });
  await userEvent.clear(line);
  await userEvent.type(line, "make dev");
  await userEvent.type(screen.getByRole("textbox", { name: "Port of backend" }), "30x01");
  await userEvent.click(button("Remove frontend"));
  expect(posted()).toEqual([]);
  await userEvent.click(button("Save"));
  expect(posted()).toEqual([[PATH, { commands: [command("backend", "make dev", 3001)] }]]);
});

it("keeps what was typed when it is refused, and says why", async () => {
  kept.confirmed = true;
  await show();
  await userEvent.clear(screen.getByRole("textbox", { name: "Command of backend" }));
  call.mockRejectedValueOnce(new Error("backend needs a command, on one line."));
  await userEvent.click(button("Save"));
  expect((await screen.findByRole("alert")).textContent).toBe("backend needs a command, on one line.");
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Command of backend" }).value).toBe("");
  await userEvent.click(button("Undo changes"));
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Command of backend" }).value).toBe("uv run app");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("adds one that was found beside them, or another", async () => {
  await show();
  await userEvent.click(button("Add a command"));
  await userEvent.click(screen.getByRole("menuitem", { name: "docker compose up in the folder" }));
  await userEvent.click(button("Add a command"));
  const names = within(screen.getByRole("table")).getAllByRole<HTMLInputElement>("textbox", { name: /^Name/ });
  expect(names.map((each) => each.value)).toEqual(["backend", "frontend", "my-app", "backend 2"]);
});

it("finds them again", async () => {
  kept = { ...kept, confirmed: true, commands: [command("backend", "make old")] };
  await show();
  await userEvent.click(button("Find them again"));
  expect(posted()).toEqual([[PATH, { commands: null }]]);
  expect(await screen.findByRole("button", { name: "Confirm" })).toBeTruthy();
});

it("is a section of the project's in Settings", async () => {
  const actions = { openWorkflows: () => {}, openSkills: () => {} };
  render(<SettingsDialog section="Run commands" actions={actions} onClose={() => {}} />);
  expect(await screen.findByRole("heading", { name: "Run commands" })).toBeTruthy();
  expect(await screen.findByRole("table")).toBeTruthy();
});
