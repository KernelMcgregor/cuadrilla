// @vitest-environment jsdom
// The open chat's header (chats/ChatHeader.tsx): what it says, Stop, Mark done, and a lone agent's
// actions.

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChatHeader } from "../src/renderer/chats/ChatHeader";
import type { ListedChat } from "../src/renderer/chats/list";
import { modelName } from "../src/renderer/chats/models";
import { OpenWorkflowContext } from "../src/renderer/layout/reveal";
import type { AgentView } from "../src/renderer/tasks/state";
import { agent, live } from "./fixtures/live";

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
  refuse = null;
  call = vi.fn(async (_method: string, path: string) => {
    if (path === refuse) throw new Error("no such run");
    if (path.endsWith("/archive")) return { confirm: "2 commits not merged" };
    return {};
  });
  window.openfleet = { agentd: { call } } as unknown as typeof window.openfleet;
});
afterEach(cleanup);

const show = (chat: ListedChat, agents: AgentView[]) =>
  render(<ChatHeader chat={chat} project="my-app" state={live(agents)} />);
const posts = () =>
  call.mock.calls.filter(([method]) => method === "POST").map(([, path]) => path);

describe("ChatHeader", () => {
  it("says the chat's title, branch, what its lead runs on and its workers", () => {
    show(CHAT, [LEAD, CORE]);
    expect(screen.getByRole("heading", { name: "Fix the login" })).toBeTruthy();
    expect(screen.getByText("chat/login")).toBeTruthy();
    expect(document.getElementById("chat-actions")).toBeTruthy(); // for the open tab's actions
    expect(screen.getByText("Lead · claude · Opus · 1 worker · working")).toBeTruthy();
    // With more agents, each has its actions on its card in the Team tab.
    expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
  });

  it("shows a chat's branch without orch/, and in full on hover", () => {
    const branch = "orch/show-odds-every-source";
    const { unmount } = show({ ...CHAT, branch }, [LEAD, CORE]);
    expect(screen.getByText("show-odds-every-source").title).toBe(branch);
    unmount();

    const repo = { name: "backend", branch, base: "main", added: 1, removed: 0 };
    const repos = [{ ...repo, merged: false, edited_by: null, tests: null }];
    show({ ...CHAT, branch: null, repos }, [LEAD, CORE]);
    expect(screen.getByText("backend · show-odds-every-source").title).toBe(`backend · ${branch}`);
  });

  it("says the title once, though the lead's name is made from it", () => {
    show(CHAT, [{ ...LEAD, name: "fix-the-login", title: "Fix the login" }]);
    const header = screen.getByRole("banner").textContent ?? "";
    expect(header.match(/fix.the.login/gi)).toHaveLength(1);
    expect(header).toContain("Lead · claude · Opus");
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
    expect(screen.getByText("Workflow: Spec, build, approve · working")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Edit workflow" }));
    expect(opened).toHaveBeenCalledWith("spec-build-approve");
  });

  it("has a chip for each repository the chat changed, in a folder of several", () => {
    const repo = (name: string) => ({
      ...{ name, branch: "chat/login", added: 1, removed: 0, merged: false },
      ...{ edited_by: null, tests: null },
    });
    show({ ...CHAT, branch: null, repos: [repo("backend"), repo("frontend")] }, [LEAD]);
    expect(screen.getByText("backend · chat/login")).toBeTruthy();
    expect(screen.getByText("frontend · chat/login")).toBeTruthy();
    cleanup();
    show({ ...CHAT, branch: null, repos: ["a", "b", "c", "d"].map(repo) }, [LEAD]);
    expect(screen.getByText("4 repos").title).toContain("d · chat/login");
  });

  it("says that the chat waits on you", () => {
    show({ ...CHAT, state: "waiting" }, [{ ...LEAD, status: "done" }]);
    expect(screen.getByText("Lead · claude · Opus · 1 worker · waiting on you")).toBeTruthy();
  });

  it("says who is in a chat that is ready to test, and that it is", () => {
    const ready = { chat: CHAT.id, project: "my-app", round: 1, since: null, preview: true, commits: "you" };
    const state = live([{ ...LEAD, status: "done" }, CORE], { ready: [ready] });
    render(<ChatHeader chat={{ ...CHAT, state: "waiting" }} project="my-app" state={state} />);
    expect(screen.getByText("Lead · claude · Opus · 1 worker · ready to test")).toBeTruthy();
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

  it("offers Mark done in review, and nothing to stop", async () => {
    const done = [LEAD, CORE].map((each) => ({ ...each, status: "done" as const }));
    show({ ...CHAT, state: "in_review" }, done);
    expect(screen.getByText(/· finished$/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Mark done" }));
    await waitFor(() => expect(posts()).toEqual(["/api/projects/my-app/chats/lead-1a2b/done"]));
  });

  it("has the actions of a chat's only agent", async () => {
    show({ ...CHAT, agents: 1 }, [{ ...LEAD, paused_by_user: true }]);
    expect(screen.getByText("Taken over")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Actions for Lead" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Archive" }));
    expect(await screen.findByRole("alertdialog", { name: "Archive Lead?" })).toBeTruthy();
  });

  it("shows an archived chat, whose agents the live state leaves out", () => {
    show({ ...CHAT, state: "in_review", archived: true }, []);
    expect(screen.getByRole("heading", { name: "Fix the login" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mark done" })).toBeNull();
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
