// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import { FOLLOW_MS } from "../src/renderer/chats/api";
import type { TabId } from "../src/renderer/layout/model";
import { RevealContext } from "../src/renderer/layout/reveal";
import { offerAttachment, takeOffered } from "../src/renderer/session/offered";
import { selectAgent, selectedAgent } from "../src/renderer/session/selection";
import type { LiveState } from "../src/renderer/tasks/state";
import { chatIdOf, members, type TeamMessage } from "../src/renderer/team/team";
import { TeamPanel } from "../src/renderer/team/TeamPanel";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";
import { fakeTerminal } from "./fixtures/terminal";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

const LEAD = "lead-1a2b";
const CORE = "core-3f2a";
const UI = "ui-5e6f";

const said = (
  id: number,
  sender_id: string,
  recipient_id: string,
  body: string,
  fields: Partial<TeamMessage> = {},
): TeamMessage => ({
  id,
  sender_id,
  recipient_id,
  body,
  attachment_path: null,
  mode: "queued",
  contract: false,
  created_at: `2026-12-22T14:0${id}:00+00:00`,
  delivered_at: "2026-12-22T14:30:00+00:00",
  withdrawn_at: null,
  ...fields,
});

const list = (agent_id: string, name: string, status: string, steps: [string, string][] = []) => ({
  agent_id,
  name,
  status,
  steps: steps.map(([text, state]) => ({ text, state })),
  done: steps.filter(([, state]) => state === "done").length,
  total: steps.length,
  source: steps.length > 0 ? "agent" : null,
});

const STATE = live([
  agent(LEAD, { name: "lead", role: "lead", model: "opus", owned_paths: null }),
  agent(CORE, {
    name: "core",
    parent_id: LEAD,
    status: "running",
    owned_paths: ["src/api/**", "src/db.ts"],
  }),
  agent(UI, { name: "ui", parent_id: CORE, owned_paths: [] }),
  agent("other-9c9c", { name: "other", role: "lead" }),
]);

let call: ReturnType<typeof vi.fn>;
let checklists: ReturnType<typeof list>[];
let messages: Record<string, TeamMessage[]>;
let pushState: (state: unknown) => void;
let reveal: ReturnType<typeof vi.fn<(id: TabId) => void>>;

beforeEach(() => {
  checklists = [
    list(LEAD, "lead", "done"),
    list(CORE, "core", "running", [
      ["Change the event", "done"],
      ["Run the tests", "in_progress"],
    ]),
    list(UI, "ui", "done", [["Draw it", "done"]]),
    list("docs-7a7a", "docs", "done"),
  ];
  messages = {
    [LEAD]: [
      said(1, LEAD, CORE, "take the API"),
      said(3, CORE, LEAD, "LoginChanged { id, at }", {
        contract: true,
        attachment_path: ".agents/notes/event.md",
      }),
      said(4, CORE, LEAD, "never mind", { withdrawn_at: "2026-12-22T14:05:00+00:00" }),
    ],
    [CORE]: [said(2, UI, CORE, "which event?", { mode: "blocking", delivered_at: null })],
  };
  reveal = vi.fn<(id: TabId) => void>();
  call = vi.fn(async (method: string, path: string) => {
    if (method === "POST") return {};
    if (path === `/api/projects/my-app/chats/${LEAD}/checklists`) {
      return { checklists: structuredClone(checklists) };
    }
    const lead = /^\/api\/teams\/(.+)\/messages$/.exec(path)?.[1];
    if (lead) return { lead_id: lead, messages: structuredClone(messages[lead] ?? []) };
    throw new Error(`no reply for ${path}`);
  });
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    forge: noForge(),
    dictation: fakeDictation().api,
    issues: noIssues(),
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      call: call as unknown as typeof window.openfleet.agentd.call,
      current: async () => STATE,
      onState: (callback) => {
        pushState = callback;
        return () => {};
      },
      watchEvents: () => () => {},
      watchChat: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: noGit(),
    preview: fakePreview().api,
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function open(id = LEAD) {
  selectAgent(id);
  render(
    <RevealContext.Provider value={reveal}>
      <TeamPanel />
    </RevealContext.Provider>,
  );
  const log = await screen.findByRole("list", { name: "Messages" });
  await within(log).findByText("take the API");
  return log;
}

const roster = () => within(screen.getByRole("region", { name: "Agents of this chat" }));
const card = (name: string) => roster().getByRole("listitem", { name });

describe("the chat's team", () => {
  const agents = STATE.projects[0].agents;

  it("is the lead's, whichever of its agents is picked", () => {
    expect(chatIdOf(UI, agents)).toBe(LEAD);
    expect(chatIdOf(LEAD, agents)).toBe(LEAD);
    expect(chatIdOf("gone-0000", agents)).toBe("gone-0000");
  });

  it("ends in a cycle of parents", () => {
    const cycle = [agent("a", { parent_id: "b" }), agent("b", { parent_id: "a" })];
    expect(["a", "b"]).toContain(chatIdOf("a", cycle));
    expect(members("a", cycle, []).map((each) => each.id)).toEqual(["a", "b"]);
  });
});

describe("TeamPanel", () => {
  it("keeps the messages and the workers of an archived lead below the chat's", async () => {
    const state = structuredClone(STATE);
    state.projects[0].agents = state.projects[0].agents.filter((each) => each.id !== CORE);
    window.openfleet.agentd.current = async () => state;
    const log = await open();
    await within(log).findByText("which event?");
    expect(card("core").textContent).toContain("archived");
    expect(card("ui").textContent).not.toContain("archived");
  });

  it("lists the chat's agents, each under the one that started it", async () => {
    await open(UI);
    await roster().findByRole("listitem", { name: "docs" });
    const rows = [...screen.getByRole("region", { name: "Agents of this chat" }).querySelectorAll(".member")];
    expect(
      rows.map((row) => [row.getAttribute("aria-label"), (row as HTMLElement).dataset.depth]),
    ).toEqual([
      ["lead", "0"],
      ["core", "1"],
      ["ui", "2"],
      ["docs", "1"],
    ]);
    // docs is in the checklists alone: the live state leaves archived agents out.
    expect(card("docs").textContent).toContain("archived");
  });

  it("shows each agent's model, owned files and checklist", async () => {
    await open();
    const core = card("core");
    await within(core).findByLabelText("core: 1 of 2 steps done");
    expect(core.textContent).toContain("sonnet");
    expect(core.textContent).toContain("Owns src/api/**, src/db.ts");
    expect(core.querySelector("details")?.open).toBe(true);
    expect(within(core).getByText("Run the tests").closest("li")?.dataset.state).toBe("in_progress");
    expect(card("lead").textContent).toContain("May edit any file");
    expect(card("ui").textContent).toContain("Owns no files");
    expect(card("ui").querySelector("details")?.open).toBe(false);
  });

  it("shows every message between them in order, with the contracts marked", async () => {
    const log = await open();
    const rows = within(log).getAllByRole("listitem");
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "lead to core",
      "ui to core",
      "core to lead",
    ]);
    expect(rows.map((row) => within(row).queryByText("contract") !== null)).toEqual([
      false,
      false,
      true,
    ]);
    expect(rows[1].textContent).toContain("blocking");
    expect(rows[1].textContent).toContain("not read yet");
    expect(rows[2].textContent).toContain(".agents/notes/event.md");
    expect(log.textContent).not.toContain("never mind");
    const local = new Date("2026-12-22T14:01:00Z").toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    expect(rows[0].textContent).toContain(local);
  });

  it("opens an agent's own conversation in the Chat tab", async () => {
    await open();
    await userEvent.click(within(card("core")).getByRole("button", { name: "core" }));
    expect(selectedAgent()).toBe(CORE);
    expect(reveal).toHaveBeenCalledWith("chat");
  });

  it("messages one agent, a worker first, and clears the box", async () => {
    await open();
    const to = screen.getByRole("combobox", { name: "To" }) as HTMLSelectElement;
    expect(to.value).toBe(CORE);
    // An archived agent takes no message.
    expect([...to.options].map((option) => option.textContent)).toEqual(["lead", "core", "ui"]);
    await userEvent.selectOptions(to, "ui");
    await userEvent.type(screen.getByRole("textbox", { name: "Message to ui" }), "use the tokens");
    await userEvent.click(screen.getByRole("button", { name: "Send now" }));
    expect(call).toHaveBeenCalledWith("POST", `/api/agents/${UI}/messages`, {
      message: "use the tokens",
    });
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message to ui" })).toHaveProperty("value", ""),
    );
    expect(screen.queryByText(/Sent to/)).toBeNull();
  });

  it("leaves what the Preview offered to the Chat tab's composer", async () => {
    const element = { kind: "file", path: "src/login.ts" } as const;
    offerAttachment(CORE, element);
    await open();
    expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
    expect(takeOffered(CORE)).toEqual([element]);
  });

  it("reads the messages again while an agent works, and not once none does", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const log = await open();
    messages[LEAD].push(said(5, CORE, LEAD, "done"));
    await act(() => vi.advanceTimersByTimeAsync(FOLLOW_MS));
    expect(within(log).getByText("done")).toBeTruthy();

    const idle: LiveState = structuredClone(STATE);
    idle.projects[0].agents[1].status = "done";
    await act(async () => pushState(idle));
    const before = call.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(FOLLOW_MS * 2));
    expect(call.mock.calls.length).toBe(before);
  });

  it("says why the messages can't be read, and keeps the roster", async () => {
    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    call.mockImplementation(async (method: string, path: string) => {
      if (path.startsWith("/api/teams/")) throw new Error("agentd is not reachable");
      return plain(method, path);
    });
    selectAgent(LEAD);
    render(<TeamPanel />);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("agentd is not reachable"),
    );
    expect(card("core")).toBeTruthy();
  });
});
