// @vitest-environment jsdom
// The open chat's header (chats/ChatHeader.tsx): what it says, Stop, Mark done, and a lone agent's
// actions.

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePicked, type Picked } from "../src/renderer/changes/selection";
import { ChatHeader } from "../src/renderer/chats/ChatHeader";
import type { ListedChat } from "../src/renderer/chats/list";
import { modelName } from "../src/renderer/chats/models";
import { OpenWorkflowContext, RevealContext } from "../src/renderer/layout/reveal";
import type { AgentView } from "../src/renderer/tasks/state";
import { agent, live } from "./fixtures/live";
import { whole, windowOf } from "./fixtures/width";

const CHAT: ListedChat = {
  id: "lead-1a2b",
  title: "Fix the login",
  state: "working",
  workflow: "default",
  branch: "chat/login",
  agents: 2,
};
const LEAD = agent("lead-1a2b", { name: "lead", role: "lead", model: "opus", status: "running" });
const CORE = agent("core-3f2a", { name: "core", parent_id: "lead-1a2b", status: "running" });

let call: ReturnType<typeof vi.fn>;
let refuse: string | null;

beforeEach(() => {
  windowOf(1440);
  refuse = null;
  call = vi.fn(async (_method: string, path: string) => {
    if (path === refuse) throw new Error("no such run");
    if (path.endsWith("/archive")) return { confirm: "2 commits not merged" };
    return {};
  });
  window.openfleet = { agentd: { call } } as unknown as typeof window.openfleet;
});
afterEach(cleanup);
afterEach(whole);

const show = (chat: ListedChat, agents: AgentView[]) =>
  render(<ChatHeader chat={chat} project="my-app" state={live(agents)} />);
const posts = () =>
  call.mock.calls.filter(([method]) => method === "POST").map(([, path]) => path);

describe("ChatHeader", () => {
  it("says the chat's title, branch and how it stands", () => {
    show(CHAT, [LEAD, CORE]);
    expect(screen.getByRole("heading", { name: "Fix the login" })).toBeTruthy();
    expect(screen.getByText("chat/login")).toBeTruthy();
    expect(document.getElementById("chat-actions")).toBeTruthy(); // for the open tab's actions
    expect(screen.getByText("Working")).toBeTruthy();
    // With more agents, each has its actions on its card in the Team tab.
    expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
  });

  it("has its repositories in one menu on a small window, and leaves its actions to the list", async () => {
    windowOf(1280);
    const repo = { path: "/w", branch: "chat/login", base: "main", changed: true, added: 3, removed: 1 };
    const repos = [
      { ...repo, name: "backend" },
      { ...repo, name: "frontend", changed: false, added: 0, removed: 0 },
    ];
    show({ ...CHAT, state: "in_review" }, [{ ...LEAD, status: "done", repos } as AgentView]);
    expect(screen.queryByRole("button", { name: /^backend/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Chat actions" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "2 repos" }));
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(items).toEqual(["backend+3 −1", "frontendno changes"]);
  });

  it("shows a chat's branch without orch/, and in full on hover", () => {
    const branch = "orch/show-odds-every-source";
    show({ ...CHAT, branch }, [LEAD, CORE]);
    expect(screen.getByText("show-odds-every-source").title).toBe(branch);
  });

  it("says the title once, though the lead's name is made from it", () => {
    show(CHAT, [{ ...LEAD, name: "fix-the-login", title: "Fix the login" }]);
    const header = screen.getByRole("banner").textContent ?? "";
    expect(header.match(/fix.the.login/gi)).toHaveLength(1);
  });

  it("says the workflow the chat runs when it is its own, with the way to its editor", async () => {
    const opened = vi.fn();
    render(
      <OpenWorkflowContext.Provider value={opened}>
        <ChatHeader
          chat={{ ...CHAT, workflow: "spec-build-approve" }}
          project="my-app"
          state={live([LEAD, CORE])}
        />
      </OpenWorkflowContext.Provider>,
    );
    expect(screen.getByText("Workflow: Spec, build, approve")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Edit workflow" }));
    expect(opened).toHaveBeenCalledWith("spec-build-approve");
  });

  describe("in a folder of several repositories", () => {
    const repo = (name: string, added = 0, removed = 0, changed = added + removed > 0) => ({
      ...{ name, branch: "chat/login", base: "main", added, removed, changed },
    });
    const chips = () =>
      [...document.querySelectorAll(".chat-repo")].map((each) => each.textContent);
    const across = { ...CHAT, branch: null };

    it("has a chip for each, those it changed first, with its lines or no changes", () => {
      show(across, [{ ...LEAD, repos: [repo("backend"), repo("docs", 0, 0, true), repo("web", 4, 1)] }]);
      expect(chips()).toEqual(["docs changed", "web +4 −1", "backend no changes"]);
      expect(screen.getByRole("button", { name: /^web/ }).title).toBe("web · chat/login");
    });

    it("says which the plan that waits for you changes", () => {
      show({ ...across, planned: ["web"] }, [{ ...LEAD, repos: [repo("backend"), repo("web")] }]);
      expect(chips()).toEqual(["backend no changes", "web planned"]);
    });

    it("shows their branch before any of them has changed", () => {
      show(across, [{ ...LEAD, repos: [repo("backend"), repo("web")] }]);
      expect(screen.getByTitle("chat/login").tagName).toBe("CODE");
    });

    it("counts what a worker changed in a workspace of its own", () => {
      const lead = { ...LEAD, repos: [repo("backend"), repo("web")] };
      show(across, [lead, { ...CORE, repos: [repo("backend"), repo("web", 3, 2)] }]);
      expect(chips()).toEqual(["web +3 −2", "backend no changes"]);
    });

    it("shows a repository's files alone in Changes, also one from the menu of the others", async () => {
      const reveal = vi.fn();
      const seen: Picked[] = [];
      const Shown = () => {
        seen.push(usePicked(CHAT.id));
        return null;
      };
      const repos = [repo("a", 1), repo("b", 1), repo("c", 1), repo("d")];
      render(
        <RevealContext.Provider value={reveal}>
          <ChatHeader chat={across} project="my-app" state={live([{ ...LEAD, repos }])} />
          <Shown />
        </RevealContext.Provider>,
      );
      await userEvent.click(screen.getByRole("button", { name: /^b / }));
      expect(seen.at(-1)).toEqual({ path: null, agent: CHAT.id, repo: "b" });
      expect(reveal).toHaveBeenCalledWith("changes");
      await userEvent.click(screen.getByRole("button", { name: "1 more" }));
      await userEvent.click(screen.getByRole("menuitem", { name: /^d.*no changes/ }));
      expect(seen.at(-1)?.repo).toBe("d");
    });

    it("says what an archived chat changed, with nothing to open", () => {
      const row = { ...repo("web", 2, 1), merged: true, edited_by: null, tests: null };
      show({ ...across, archived: true, repos: [row] }, []);
      expect(chips()).toEqual(["web +2 −1"]);
      expect(screen.getByRole("button", { name: /^web/ })).toHaveProperty("disabled", true);
    });
  });

  it("says that the chat waits on you", () => {
    show({ ...CHAT, state: "waiting" }, [{ ...LEAD, status: "done" }]);
    expect(screen.getByText("Waiting on you")).toBeTruthy();
  });

  it("says that a plan waits for you", () => {
    const plan = { id: 8, agent_id: CHAT.id, question: "The plan", kind: "plan" };
    const state = live([{ ...LEAD, status: "done" }], { decisions: [plan] });
    render(<ChatHeader chat={{ ...CHAT, state: "waiting" }} project="my-app" state={state} />);
    expect(screen.getByText("Plan waiting for you")).toBeTruthy();
  });

  it("says that an issue waits for your OK", () => {
    const asked = { id: 8, agent_id: CHAT.id, question: "New issue?", kind: "issue_action" };
    const state = live([{ ...LEAD, status: "done" }], { decisions: [asked] });
    render(<ChatHeader chat={{ ...CHAT, state: "waiting" }} project="my-app" state={state} />);
    expect(screen.getByText("Waiting for your OK")).toBeTruthy();
  });

  it("says that a chat is ready to test", () => {
    const ready = { chat: CHAT.id, project: "my-app", round: 1, since: null, preview: true, commits: "you" };
    const state = live([{ ...LEAD, status: "done" }, CORE], { ready: [ready] });
    render(<ChatHeader chat={{ ...CHAT, state: "waiting" }} project="my-app" state={state} />);
    expect(screen.getByText("Ready to test")).toBeTruthy();
  });

  it("stops the working agents, the workers before the lead", async () => {
    show(CHAT, [LEAD, CORE]);
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(posts()).toEqual(["/api/agents/core-3f2a/stop", "/api/agents/lead-1a2b/stop"]);
  });

  it("still stops the lead when a worker won't stop, and says why", async () => {
    refuse = "/api/agents/core-3f2a/stop";
    show(CHAT, [LEAD, CORE]);
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(posts()).toContain("/api/agents/lead-1a2b/stop");
    expect((await screen.findByRole("alert")).textContent).toBe("core: no such run");
  });

  it("has what you do to a chat in its menu, and nothing to stop in review", async () => {
    const done = [LEAD, CORE].map((each) => ({ ...each, status: "done" as const }));
    show({ ...CHAT, state: "in_review" }, done);
    expect(screen.getByText("In review")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Chat actions" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Mark done⌘D",
      "Back to working",
      "Snooze for a week",
      "Rename",
      "Archive",
      "Delete chat…",
    ]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Mark done" }));
    await waitFor(() => expect(posts()).toEqual(["/api/projects/my-app/chats/lead-1a2b/done"]));
  });

  it("has the actions of a chat's only agent", async () => {
    show({ ...CHAT, agents: 1 }, [{ ...LEAD, paused_by_user: true }]);
    expect(screen.getByText("Taken over")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Chat actions" }));
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(items.filter((item) => item === "Archive")).toHaveLength(1);
    expect(items.at(-1)).toBe("Delete chat…");
    await userEvent.click(screen.getByRole("menuitem", { name: "Change model" }));
    expect(screen.getByRole("form", { name: "Model of Lead" })).toBeTruthy();
  });

  it("gives the chat another env file, and says when it can't", async () => {
    const path = "/api/projects/my-app/chats/lead-1a2b/env-files";
    const env = { repo: "", name: "my-app", mode: "mine", by: null, why: "", own: true };
    call.mockImplementation(async (method: string, at: string) => {
      if (at !== path) return {};
      if (method === "POST") throw new Error("only the owner chooses env files");
      return { repos: [{ ...env, files: [".env"], left: {}, outdated: [], edited: [] }] };
    });
    show({ ...CHAT, state: "in_review" }, [{ ...LEAD, status: "done" }, CORE]);
    await userEvent.click(await screen.findByRole("button", { name: "Chat actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Give it its own env file" }));
    expect(call).toHaveBeenCalledWith("POST", path, { repo: "", mode: "own" });
    expect((await screen.findByRole("alert")).textContent).toContain("only the owner chooses env files");
  });

  it("shows an archived chat, whose agents the live state leaves out", () => {
    show({ ...CHAT, state: "in_review", archived: true }, []);
    expect(screen.getByRole("heading", { name: "Fix the login" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Land" })).toBeNull();
  });
});

describe("modelName", () => {
  it("uses the program's label, else reads the id", () => {
    const names = ["opus", "claude-opus-5-5", "claude-haiku-5-5-20261001", "gpt-5.2", "some/model:x"];
    expect(names.map((name) => modelName(live([]).providers[0], name))).toEqual([
      "Opus",
      "Opus 5.5",
      "Haiku 5.5",
      "GPT-5.2",
      "some/model:x",
    ]);
  });
});
