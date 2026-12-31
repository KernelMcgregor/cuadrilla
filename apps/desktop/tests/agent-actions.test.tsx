// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import type { TabId } from "../src/renderer/layout/model";
import { RevealContext } from "../src/renderer/layout/reveal";
import { selectAgent, selectedAgent } from "../src/renderer/session/selection";
import { TeamPanel } from "../src/renderer/team/TeamPanel";
import { fakeDiagram } from "./fixtures/diagram";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { fakeTerminal } from "./fixtures/terminal";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

let pushState: (state: unknown) => void;
let reveal: ReturnType<typeof vi.fn<(id: TabId) => void>>;
let terminal: ReturnType<typeof fakeTerminal>;
let call: ReturnType<typeof vi.fn>;
/** What a POST to a path answers. By path, since the Team tab's reads use the same `call`. */
let answers: Record<string, (body: unknown) => unknown>;

beforeEach(() => {
  reveal = vi.fn<(id: TabId) => void>();
  terminal = fakeTerminal();
  answers = {};
  call = vi.fn(async (method: string, path: string, body?: unknown) => {
    if (method === "POST") return answers[path]?.(body) ?? {};
    if (path.endsWith("/checklists")) return { checklists: [DOCS] };
    return { messages: [] };
  });
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    forge: noForge(),
    dictation: fakeDictation().api,
    diagram: fakeDiagram(),
    issues: noIssues(),
    service: {
      status: async () => RUNNING,
      onStatus: () => () => {},
    },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      watchEvents: () => () => {},
      watchChat: () => () => {},
      call: call as unknown as typeof window.openfleet.agentd.call,
      current: async () => TEAM,
      onState: (callback) => {
        pushState = callback;
        return () => {};
      },
    },
    terminal: terminal.api,
    git: noGit(),
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

/** Archived: the checklists alone name it. */
const DOCS = {
  agent_id: "docs-7a7a",
  name: "docs",
  status: "done",
  steps: [],
  done: 0,
  total: 0,
  source: null,
};

const TEAM = live(
  [
    agent("lead-1a2b", {
      name: "fix-login",
      role: "lead",
      model: "opus",
      status: "running",
      context: { tokens: 48_000, window: 200_000, percent: 24, compacted: false },
    }),
    agent("w-3f2a", { name: "tests", parent_id: "lead-1a2b", status: "waiting", paused_by_user: true }),
  ],
  { decisions: [{ id: 7, agent_id: "w-3f2a", state: "open" }] },
);

const card = (name: string) =>
  within(screen.getByRole("region", { name: "Agents of this chat" })).getByRole("listitem", { name });

async function showTeam() {
  selectAgent("lead-1a2b");
  render(
    <RevealContext.Provider value={reveal}>
      <TeamPanel />
    </RevealContext.Provider>,
  );
  await screen.findByRole("listitem", { name: "docs" });
}

/** Picks the agent: its actions are in its details. */
async function details(name: string) {
  await userEvent.click(within(card(name)).getByRole("button", { name }));
  return within(screen.getByRole("article", { name }));
}

async function choose(name: string, action: string) {
  await userEvent.click((await details(name)).getByRole("button", { name: `Actions for ${name}` }));
  await userEvent.click(screen.getByRole("menuitem", { name: action }));
}

describe("an agent's actions in the Team tab", () => {
  it("shows its status, context, and whether it waits on you or is taken over", async () => {
    await showTeam();
    const lead = card("Lead");
    expect(within(lead).getByText("Working")).toBeTruthy();
    expect(within(lead).getByTitle("ctx 24% · 48k of 200k").textContent).toBe("claude · Opus");
    expect(within(card("tests")).getByText("Waiting on you · Taken over")).toBeTruthy();
  });

  it("says that a finished agent whose agents still work waits for them", async () => {
    await showTeam();
    act(() => pushState(live([agent("lead-1a2b", { name: "fix-login", role: "lead", children_running: 1 })])));
    expect(within(card("Lead")).getByText("Waiting for its agents")).toBeTruthy();
  });

  it("has none for an archived agent", async () => {
    await showTeam();
    expect((await details("docs")).queryByRole("button", { name: "Actions for docs" })).toBeNull();
  });

  it("opens the agent's terminal, and shows it with the agent's chat", async () => {
    await showTeam();
    await choose("tests", "Open terminal");
    await waitFor(() => expect(reveal).toHaveBeenCalledWith("terminal"));
    expect(terminal.api.open).toHaveBeenCalledWith("w-3f2a");
    expect(selectedAgent()).toBe("w-3f2a");
  });

  it("says why a terminal could not open", async () => {
    terminal.api.open.mockRejectedValueOnce(new Error("/gone is not a directory"));
    await showTeam();
    await choose("tests", "Open terminal");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "/gone is not a directory",
    );
    expect(reveal).not.toHaveBeenCalled();
  });

  it("takes the agent over, and shows the terminal", async () => {
    await showTeam();
    await choose("tests", "Take over");
    await waitFor(() => expect(reveal).toHaveBeenCalledWith("terminal"));
    expect(terminal.api.takeOver).toHaveBeenCalledWith("w-3f2a");
  });

  it("stops and compacts an agent", async () => {
    await showTeam();
    await choose("Lead", "Stop");
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/lead-1a2b/stop", {});

    await choose("tests", "Compact");
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/w-3f2a/compact", {});
  });

  it("asks before archiving an agent with unmerged work", async () => {
    await showTeam();
    answers["/api/agents/w-3f2a/archive"] = (body) =>
      (body as { confirm?: boolean }).confirm ? {} : { confirm: "2 commits not merged" };
    const user = userEvent.setup();
    await choose("tests", "Archive");
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/w-3f2a/archive", {});

    const ask = await screen.findByRole("alertdialog", { name: "Archive tests?" });
    expect(within(ask).getByText(/2 commits not merged/)).toBeTruthy();
    await user.click(within(ask).getByRole("button", { name: "Archive anyway" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/w-3f2a/archive", {
      confirm: true,
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("changes an agent's model and effort", async () => {
    await showTeam();
    const user = userEvent.setup();
    await choose("tests", "Change model");
    const form = screen.getByRole("form", { name: "Model of tests" });
    const model = within(form).getByLabelText("Model");
    expect((model as HTMLInputElement).value).toBe("sonnet");
    await user.clear(model);
    await user.type(model, "opus");
    await user.selectOptions(within(form).getByLabelText("Effort"), "high");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/w-3f2a/model", {
      model: "opus",
      effort: "high",
    });
    expect(screen.queryByRole("form", { name: "Model of tests" })).toBeNull();
  });

  it("clears the model to the default when left empty, and keeps what wasn't edited", async () => {
    await showTeam();
    const user = userEvent.setup();
    await choose("tests", "Change model");
    const form = screen.getByRole("form", { name: "Model of tests" });
    await user.clear(within(form).getByLabelText("Model"));
    await user.click(within(form).getByRole("button", { name: "Save" }));
    // A missing key keeps the value: the effort stays whatever the agent inherits.
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/w-3f2a/model", { model: null });
  });

  it("sends nothing when saved unchanged, so an inherited model stays inherited", async () => {
    await showTeam();
    const user = userEvent.setup();
    await choose("tests", "Change model");
    const form = screen.getByRole("form", { name: "Model of tests" });
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(call.mock.calls.filter(([method]) => method === "POST")).toEqual([]);
    expect(screen.queryByRole("form", { name: "Model of tests" })).toBeNull();
  });

  it("shows agentd's error in its details", async () => {
    await showTeam();
    answers["/api/agents/lead-1a2b/compact"] = () => {
      throw new Error("nothing to compact");
    };
    await choose("Lead", "Compact");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "nothing to compact",
    );
  });
});
