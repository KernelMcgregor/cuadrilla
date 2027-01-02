// @vitest-environment jsdom
// What sets up a chat's copy of each repository: chosen in Settings > Worktrees (docs/design/68), and
// how it went, on its card in the chat (docs/design/69).

import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SettingsDialog } from "../src/renderer/settings/SettingsDialog";
import { took, useChatSetup, type RepoSetup, type Setup } from "../src/renderer/setup/setup";
import { SetupCard } from "../src/renderer/setup/SetupCard";
import { WorktreeSettings } from "../src/renderer/setup/WorktreeSettings";
import { agent, live } from "./fixtures/live";

const PATH = "/api/projects/my-app/setup";
const CHAT = "/api/projects/my-app/chats/lead-1a2b/setup";

let repos: RepoSetup[];
const call = vi.fn(async (method: string, path: string, body?: unknown): Promise<unknown> => {
  if (path.endsWith("/env-files")) return { repos: [] };
  if (path.startsWith(`${CHAT}/output`)) return { text: "first line\nlast line", cut: false };
  if (method === "POST" && path === PATH) {
    const { repo, command } = body as { repo: string; command: string };
    repos = repos.map((each) => (each.repo === repo ? { ...each, command, confirmed: true } : each));
  }
  return { project: "my-app", repos };
});
const posted = () =>
  call.mock.calls.filter(([method]) => method === "POST").map(([, path, body]) => [path, body]);
const button = (name: string, within_: HTMLElement = document.body) =>
  within(within_).getByRole<HTMLButtonElement>("button", { name });

beforeEach(() => {
  const found = { confirmed: false, command: "uv sync", found: "uv sync", found_in: ["uv.lock"] };
  const npm = { command: "npm ci", found: "npm ci", found_in: ["package-lock.json"] };
  repos = [
    { repo: "backend", name: "backend", ...found },
    { repo: "frontend", name: "frontend", confirmed: true, ...npm },
  ];
  call.mockClear();
  window.openfleet = {
    service: { status: async () => ({ state: "running" }), onStatus: () => () => {} },
    agentd: { call, current: async () => live([agent("lead-1a2b")]), onState: () => () => {} },
  } as unknown as typeof window.openfleet;
});
afterEach(cleanup);
afterEach(() => void vi.useRealTimers());

describe("Settings > Worktrees", () => {
  const show = async () => {
    render(<WorktreeSettings project="my-app" />);
    const backend = await screen.findByRole("form", { name: "backend" });
    await waitFor(() => expect(button("Use this", backend).disabled).toBe(false));
    return { backend, frontend: screen.getByRole("form", { name: "frontend" }) };
  };

  it("keeps what was found only once you choose it", async () => {
    const { backend, frontend } = await show();
    expect(backend.textContent).toContain("Found in uv.lock. It won’t run until you choose Use this.");
    expect(frontend.textContent).toContain("You chose this");
    expect(posted()).toEqual([]);
    await userEvent.click(button("Use this", backend));
    expect(posted()).toEqual([[PATH, { repo: "backend", command: "uv sync" }]]);
    await waitFor(() => expect(backend.textContent).toContain("You chose this"));
    expect(backend.textContent).not.toContain("won’t run");
  });

  it("takes another command, or none", async () => {
    const { frontend } = await show();
    const line = within(frontend).getByRole<HTMLInputElement>("textbox");
    await userEvent.clear(line);
    await userEvent.type(line, "make deps{Enter}");
    await waitFor(() => expect(frontend.textContent).toContain("You chose this"));
    expect(frontend.textContent).toContain("package-lock.json says npm ci.");
    await userEvent.clear(line);
    await userEvent.click(button("Use this", frontend));
    expect(posted()).toEqual([
      [PATH, { repo: "frontend", command: "make deps" }],
      [PATH, { repo: "frontend", command: "" }],
    ]);
  });

  it("keeps what was typed when it is refused, and says why", async () => {
    const { frontend } = await show();
    const line = within(frontend).getByRole<HTMLInputElement>("textbox");
    await userEvent.type(line, " --all");
    call.mockRejectedValueOnce(new Error("The setup command must be on one line."));
    await userEvent.click(button("Use this", frontend));
    expect((await screen.findByRole("alert")).textContent).toBe("The setup command must be on one line.");
    expect(line.value).toBe("npm ci --all");
  });

  it("says when there is nothing to set up, and is a section of the project", async () => {
    repos = [];
    const actions = { openWorkflows() {}, openSkills() {} };
    render(<SettingsDialog section="Worktrees" actions={actions} onClose={() => {}} />);
    expect(await screen.findByText(/has no Git repository/)).toBeTruthy();
  });
});

describe("the card of a chat's setup", () => {
  const one = (name: string, state: string, fields: Partial<Setup> = {}): Setup => ({
    ...{ repo: name, name, command: "npm ci", state, seconds: 4, why: null, tail: "" },
    ...fields,
  });
  const failed = one("frontend", "failed", { why: "exit 1", tail: "last line" });
  const show = (setups: Setup[], onAnswer = vi.fn()) => {
    render(<SetupCard setups={setups} path={CHAT} started={false} onAnswer={onAnswer} />);
    return { card: screen.getByRole("region", { name: "Setting up this chat’s copy" }), onAnswer };
  };

  it("has nothing to answer while all is well", () => {
    const { card } = show([one("backend", "ready"), one("frontend", "running", { seconds: null })]);
    expect(card.textContent).toContain("1 of 2 ready");
    expect(within(card).queryByRole("button")).toBeNull();
  });

  it("shows the last lines of one that failed, and all it printed", async () => {
    const { card } = show([one("backend", "ready"), failed]);
    const output = within(card).getByLabelText("Output of frontend");
    expect(output.textContent).toBe("last line");
    expect(card.textContent).toContain("The lead knows, and hasn’t started any worker.");
    await userEvent.click(button("See all output"));
    await waitFor(() => expect(output.textContent).toBe("first line\nlast line"));
    expect(call).toHaveBeenCalledWith("GET", `${CHAT}/output?repo=frontend`);
    await userEvent.click(button("See less"));
    expect(output.textContent).toBe("last line");
  });

  it.each([
    ["Try again", "retry"],
    ["Skip it", "skip"],
  ])("answers with %s", async (name, answer) => {
    const { onAnswer } = show([failed]);
    await userEvent.click(button(name));
    expect(posted()).toEqual([[CHAT, { answer }]]);
    expect(onAnswer).toHaveBeenCalledOnce();
  });

  it("says why an answer was refused", async () => {
    const { onAnswer } = show([failed]);
    call.mockRejectedValueOnce(new Error("no setup of this chat failed"));
    await userEvent.click(button("Try again"));
    expect((await screen.findByRole("alert")).textContent).toBe("no setup of this chat failed");
    expect(onAnswer).not.toHaveBeenCalled();
    expect(button("Try again").disabled).toBe(false);
  });

  it("is read again while a setup runs, and no longer", async () => {
    vi.useFakeTimers();
    let state = "running";
    call.mockImplementation(async () => ({ run: 3, repos: [one("backend", state)] }));
    const { result } = renderHook(() => useChatSetup(CHAT, null, 0));
    await act(async () => {}); // the first read
    await act(() => vi.advanceTimersByTimeAsync(2000));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(call).toHaveBeenCalledTimes(3);
    state = "ready";
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(result.current.setups?.[0].state).toBe("ready");
    const reads = call.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(call).toHaveBeenCalledTimes(reads);
  });

  it("says how long it took", () => {
    expect([null, 0.2, 11.4, 120, 125].map(took)).toEqual(["", "1 s", "11 s", "2 min", "2 min 5 s"]);
  });
});
