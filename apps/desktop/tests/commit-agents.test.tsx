// @vitest-environment jsdom

// Whose each commit of the graph is (graph/whose.ts), as the panel's rows say it.

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { GitGraph, GraphCommit } from "../src/main/git";
import { GraphPanel } from "../src/renderer/graph/GraphPanel";
import type { AgentView, LiveState } from "../src/renderer/tasks/state";
import { noGit } from "./fixtures/git";
import { agent, live } from "./fixtures/live";

const BRANCH = "orch/invoice-export";

const commit = (hash: string, branch: string, fields: Partial<GraphCommit> = {}): GraphCommit => ({
  hash,
  parents: [],
  branch,
  refs: [],
  message: `${hash} work`,
  committerDate: "2026-01-01T12:00:00Z",
  author: "Dev",
  yours: true,
  sync: null,
  ...fields,
});

const graph = (fields: Partial<GitGraph> = {}): GitGraph => ({
  base: "main",
  commits: [commit("aaa1", BRANCH), commit("bbb2", BRANCH), commit("ccc3", BRANCH), commit("ddd4", "main")],
  branches: [
    { name: "main", head: "ddd4", upstream: null },
    { name: BRANCH, head: "aaa1", upstream: null },
  ],
  truncated: false,
  ...fields,
});

const LEAD = agent("lead-1a2b", { name: "export", title: "Invoice export to CSV", role: "lead", branch: BRANCH });
// They share the lead's worktree, and its branch is the lead's.
const ROUTE = agent("route-3c4d", { name: "CSV export route", parent_id: "lead-1a2b", branch: null });
const BUTTON = agent("button-5e6f", { name: "Export button", parent_id: "lead-1a2b", branch: null });
const CHAT = [LEAD, ROUTE, BUTTON];

const did = ({ id, name, role }: AgentView, shas: string[], repo: string | null = null) => ({
  agent_id: id,
  name,
  role,
  commits: shas.map((sha) => ({ sha, repo })),
});
const PATH = "/api/projects/my-app/chats/lead-1a2b/team";

let call: ReturnType<typeof vi.fn<(method: string, path: string) => Promise<unknown>>>;
let readGraph: ReturnType<typeof vi.fn<(project: string, repo?: string) => Promise<GitGraph>>>;

beforeEach(() => {
  call = vi.fn(async () => ({
    agents: [did(LEAD, []), did(ROUTE, ["aaa1"]), did(BUTTON, ["bbb2"])],
    other_commits: [{ sha: "ccc3", repo: null }],
  }));
  readGraph = vi.fn(async () => graph());
  window.openfleet = {
    // The branches come from a call of their own: `call` has those about the chats alone.
    agentd: {
      call: (method: string, path: string) =>
        path.endsWith("/branches") ? Promise.resolve({ repos: [] }) : call(method, path),
    },
    git: { ...noGit(), graph: readGraph },
  } as unknown as typeof window.openfleet;
});

afterEach(cleanup);

const panel = (state: LiveState, repo?: string) => (
  <GraphPanel state={state} repo={repo} look="split" onLook={() => {}} />
);
const row = (hash: string) =>
  within(screen.getByRole("list", { name: "Commits" }))
    .getAllByRole("listitem")
    .find((each) => each.dataset.commit === hash)!;
const author = (hash: string) => {
  const cell = row(hash).querySelector(".author")!;
  return (cell.querySelector(".name") ?? cell).textContent;
};
const why = (hash: string) => row(hash).querySelector(".author")?.getAttribute("title");
const look = (hash: string) => row(hash).querySelector(".ui-avatar")?.getAttribute("data-look");

it("names the agent that made each commit, of several that share one branch", async () => {
  render(panel(live(CHAT)));
  await waitFor(() => expect(author("aaa1")).toBe("CSV export route"));
  expect(author("bbb2")).toBe("Export button");
  // Each in its own colour, that of the Team tab.
  expect([look("aaa1"), look("bbb2")]).toEqual(["1", "2"]);
  expect(call).toHaveBeenCalledWith("GET", PATH);
});

it("says that it is not known whose a commit is, and never guesses the lead", async () => {
  render(panel(live(CHAT)));
  await waitFor(() => expect(author("ccc3")).toBe("Not known"));
  expect(why("ccc3")).toMatch(/record/);
  expect(author("ddd4")).toBe("You");
});

it("gives a commit of someone else its Git author", async () => {
  readGraph.mockResolvedValue(graph({ commits: [commit("ccc3", BRANCH, { yours: false })] }));
  render(panel(live(CHAT)));
  await waitFor(() => expect(author("ccc3")).toBe("Dev"));
});

it("names an agent for its commit once it landed, and one archived since", async () => {
  readGraph.mockResolvedValue(
    graph({
      commits: [commit("aaa1", "main")],
      // The chat's branch went with the merge.
      branches: [{ name: "main", head: "aaa1", upstream: null }],
    }),
  );
  render(panel(live([LEAD, BUTTON])));
  await waitFor(() => expect(author("aaa1")).toBe("CSV export route"));
});

it("shows what one agent made, whichever chat it is in", async () => {
  render(panel(live(CHAT)));
  const by = within(await screen.findByRole("region", { name: "By agent" }));
  // Those that made something here: not the lead.
  expect(by.getAllByRole("button").map((each) => each.title)).toEqual(["CSV export route", "Export button"]);
  await userEvent.click(by.getByRole("button", { name: "Export button" }));
  const rows = within(screen.getByRole("list", { name: "Commits" })).getAllByRole("listitem");
  expect(rows.map((each) => each.dataset.commit)).toEqual(["bbb2"]);
});

it("takes the commits of the repository shown, in a folder of several", async () => {
  const repos = [{ name: "backend", branch: BRANCH, base: "main", changed: true, added: 1, removed: 0 }];
  call.mockResolvedValue({ agents: [did(ROUTE, ["aaa1"], "backend"), did(BUTTON, ["bbb2"], "frontend")] });
  render(panel(live([{ ...LEAD, branch: null, repos }, ROUTE, BUTTON]), "backend"));
  await waitFor(() => expect(author("aaa1")).toBe("CSV export route"));
  expect(author("bbb2")).toBe("Not known");
});

it("draws the graph before the agents are read, and without them when they can't be", async () => {
  let fail!: (error: Error) => void;
  call.mockImplementation(() => new Promise((_, reject) => (fail = reject)));
  render(panel(live(CHAT)));
  await screen.findByText("aaa1 work");
  // The panel asks once the graph is drawn, which can be after its rows are found.
  await waitFor(() => expect(call).toHaveBeenCalled());
  expect(author("aaa1")).toBe("");
  await act(async () => fail(new Error("no such route")));
  expect(author("aaa1")).toBe("Not known");
  expect(why("aaa1")).toMatch(/couldn’t be asked/);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("asks for a chat again when its branch moved, not each time the graph is read", async () => {
  render(panel(live(CHAT)));
  await waitFor(() => expect(author("aaa1")).toBe("CSV export route"));
  const again = async (reads: number) => {
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(readGraph).toHaveBeenCalledTimes(reads));
  };
  await again(2);
  expect(call).toHaveBeenCalledTimes(1);
  // What was read stays while it is read again, and when that fails; then it is tried again.
  call.mockRejectedValue(new Error("busy"));
  const { commits, branches } = graph();
  readGraph.mockImplementation(async () =>
    graph({
      commits: [commit("eee5", BRANCH), ...commits],
      branches: branches.map((each) => (each.name === BRANCH ? { ...each, head: "eee5" } : each)),
    }),
  );
  await again(3);
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  expect([author("aaa1"), author("eee5")]).toEqual(["CSV export route", "Not known"]);
  await again(4);
  await waitFor(() => expect(call).toHaveBeenCalledTimes(3));
});

it("asks for a few chats at a time, those with a branch here first", async () => {
  let asked = 0;
  call.mockImplementation(() => ((asked += 1), new Promise(() => {})));
  const leads = Array.from({ length: 9 }, (_, n) => agent(`chat-${n}`, { role: "lead", title: `Chat ${n}` }));
  readGraph.mockResolvedValue(
    graph({ branches: leads.slice(1).map(({ branch }) => ({ name: branch!, head: "aaa1", upstream: null })) }),
  );
  render(panel(live(leads)));
  await waitFor(() => expect(asked).toBe(3));
  expect(call.mock.calls.map(([, path]) => path)).not.toContain("/api/projects/my-app/chats/chat-0/team");
});
