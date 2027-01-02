import { describe, expect, it } from "vitest";

import {
  AgentdClient,
  allowed,
  type AgentdDeps,
  OWNER_HEADER,
  SseParser,
} from "../src/main/agentd";

const BASE = "http://127.0.0.1:9123";

describe("allowed", () => {
  it("lets through the routes the IDE uses", () => {
    expect(allowed("GET", "/api/state")).toBe(true);
    expect(allowed("POST", "/api/agents")).toBe(true);
    expect(allowed("GET", "/api/ledger")).toBe(true);
    expect(allowed("POST", "/api/ledger/limit")).toBe(true);
    expect(allowed("GET", "/api/overnight")).toBe(true);
    expect(allowed("POST", "/api/overnight")).toBe(true);
    expect(allowed("POST", "/api/overnight/seen")).toBe(true);
    expect(allowed("POST", "/api/overnight/other")).toBe(false);
    expect(allowed("GET", "/api/inventory?project=my-app")).toBe(true);
    expect(allowed("POST", "/api/inventory/skill/save")).toBe(true);
    expect(allowed("POST", "/api/inventory/skill/copy")).toBe(true);
    expect(allowed("GET", "/api/inventory/instruction?project=my-app&path=%2Fa%2FAGENTS.md")).toBe(true);
    expect(allowed("GET", "/api/inventory/skill?project=my-app&path=%2Fa%2FSKILL.md")).toBe(true);
    expect(allowed("GET", "/api/diagrams")).toBe(true);
    expect(allowed("POST", "/api/diagrams")).toBe(true);
    expect(allowed("POST", "/api/capabilities")).toBe(false);
    expect(allowed("GET", "/api/automation")).toBe(true);
    expect(allowed("GET", "/api/automation?project=my+app&chat=fix-login-3f2a")).toBe(true);
    expect(allowed("POST", "/api/automation")).toBe(true);
    expect(allowed("POST", "/api/automation/other")).toBe(false);
    expect(allowed("GET", "/api/projects/my%20app/run-commands")).toBe(true);
    expect(allowed("POST", "/api/projects/my-app/run-commands")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/setup")).toBe(true);
    expect(allowed("POST", "/api/projects/my-app/setup")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/chats/lead-1a2b/setup")).toBe(true);
    for (const method of ["GET", "POST"]) {
      expect(allowed(method, "/api/projects/my-app/env-files")).toBe(true);
      expect(allowed(method, "/api/projects/my-app/chats/lead-1a2b/env-files")).toBe(true);
    }
    expect(allowed("POST", "/api/projects/my-app/chats/lead-1a2b/setup")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/chats/lead-1a2b/setup/output?repo=my%20app")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/chats/lead-1a2b/setup/output?repo=a&other=b")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/branch-flow")).toBe(true);
    expect(allowed("POST", "/api/projects/my-app/branch-flow")).toBe(true);
    expect(allowed("POST", "/api/projects/my-app/release")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/release")).toBe(false);
    // What a chat runs, with its folders and variables, is the main process's to ask.
    expect(allowed("POST", "/api/agents/fix-login-3f2a/run-commands")).toBe(false);
    expect(allowed("GET", "/api/workflows")).toBe(true);
    expect(allowed("GET", "/api/workflows?project=my-app")).toBe(true);
    expect(allowed("GET", "/api/workflows/schema")).toBe(true);
    expect(allowed("POST", "/api/workflows/check")).toBe(true);
    expect(allowed("POST", "/api/workflows/save")).toBe(true);
    expect(allowed("POST", "/api/workflows/convert")).toBe(true);
    expect(allowed("POST", "/api/workflows/copy")).toBe(true);
    expect(allowed("GET", "/api/roles?project=my-app")).toBe(true);
    expect(allowed("POST", "/api/roles/save")).toBe(true);
    expect(allowed("GET", "/api/memory")).toBe(true);
    expect(allowed("GET", "/api/memory?project=my-app&scope=private&q=a+b%26c&all=1")).toBe(true);
    for (const action of ["edit", "validate", "delete"]) {
      expect(allowed("POST", `/api/memory/${action}`)).toBe(true);
    }
    for (const action of ["stop", "compact", "archive", "model", "messages", "inbox", "cleanup"]) {
      expect(allowed("POST", `/api/agents/fix-login-3f2a/${action}`)).toBe(true);
    }
    expect(allowed("GET", "/api/agents/fix-login-3f2a/events")).toBe(true);
    expect(allowed("GET", "/api/agents/fix-login-3f2a/events?after=42")).toBe(true);
    expect(allowed("GET", "/api/agents/fix-login-3f2a/code/changes")).toBe(true);
    expect(allowed("GET", "/api/agents/fix-login-3f2a/code/commits")).toBe(true);
    expect(allowed("POST", "/api/agents/fix-login-3f2a/code/revert")).toBe(true);
    expect(allowed("GET", "/api/agents/fix-login-3f2a/code/revert")).toBe(false);
    expect(allowed("GET", "/api/agents/fix-login-3f2a/code/tree")).toBe(true);
    expect(allowed("GET", "/api/agents/fix-login-3f2a/code/patch?path=src%2Flogin.ts")).toBe(true);
    expect(allowed("POST", "/api/decisions/12/answer")).toBe(true);
    expect(allowed("GET", "/api/decisions/12/plan")).toBe(true);
    expect(allowed("POST", "/api/decisions/12/title")).toBe(true);
    expect(allowed("POST", "/api/decisions/12/draft")).toBe(true);
    expect(allowed("POST", "/api/decisions/12/plan")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/chats")).toBe(true);
    expect(allowed("GET", "/api/projects/my%20app/chats/fix-login-3f2a/record")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/chats/fix-login-3f2a/record?before=40")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/chats/fix-login-3f2a/checklists")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/chats/fix-login-3f2a/team")).toBe(true);
    expect(allowed("POST", "/api/projects/my-app/chats/fix-login-3f2a/team")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/chats/fix-login-3f2a/steps")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/chats/fix-login-3f2a/outcome")).toBe(true);
    expect(allowed("POST", "/api/projects/my-app/chats/fix-login-3f2a/outcome")).toBe(false);
    // Source control's sections by task: who made what, and the files applied from a chat.
    expect(allowed("GET", "/api/projects/my-app/chats/fix-login-3f2a/team")).toBe(true);
    expect(allowed("GET", "/api/projects/my%20app/applied")).toBe(true);
    expect(allowed("POST", "/api/projects/my-app/applied")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/chats/fix-login-3f2a/pull-request")).toBe(true);
    expect(allowed("POST", "/api/projects/my-app/chats/fix-login-3f2a/pull-request")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/chats/fix-login-3f2a/land")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/new-pull-request")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/new-pull-request?head=release%2F1&base=main&fetch=1")).toBe(true);
    expect(allowed("POST", "/api/projects/my-app/new-pull-request")).toBe(true);
    expect(allowed("POST", "/api/projects/my-app/new-pull-request/draft")).toBe(true);
    expect(allowed("POST", "/api/projects/my-app/new-pull-request/other")).toBe(false);
    // Work moved between branches, and what conflicts.
    expect(allowed("GET", "/api/projects/my%20app/branches")).toBe(true);
    expect(allowed("POST", "/api/projects/my-app/move/plan")).toBe(true);
    expect(allowed("POST", "/api/projects/my-app/move")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/move")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/chats/fix-login-3f2a/conflicts")).toBe(true);
    for (const action of ["land", "land-base", "pull-request-ready", "merge", "conflicts", "merge-over"]) {
      expect(allowed("POST", `/api/projects/my-app/chats/fix-login-3f2a/${action}`)).toBe(true);
    }
    expect(allowed("GET", "/api/projects/my%20app/workflows/spec-first/runs")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/chats?archived=1")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/chats?snoozed=1")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/chats/search?q=login%20token")).toBe(true);
    const asked = encodeURIComponent("it's (a/b)?");
    expect(allowed("GET", `/api/projects/my-app/chats/search?q=${asked}`)).toBe(true);
    expect(allowed("POST", "/api/projects/my-app/chats")).toBe(true);
    expect(allowed("POST", "/api/projects/my%20app/provider")).toBe(true);
    expect(allowed("POST", "/api/projects/my%20app/init-git")).toBe(true);
    expect(allowed("GET", "/api/projects/my-app/init-git")).toBe(false);
    expect(allowed("POST", "/api/settings")).toBe(true);
    for (const action of ["rename", "done", "looks-good", "working", "snooze", "archive", "delete", "undo", "apply"]) {
      expect(allowed("POST", `/api/projects/my-app/chats/fix-login-3f2a/${action}`)).toBe(true);
    }
    expect(allowed("POST", "/api/agents/fix-login-3f2a/restore")).toBe(true);
    expect(allowed("GET", "/api/teams/fix-login-3f2a/messages")).toBe(true);
  });

  it("refuses every other method, route or shape", () => {
    expect(allowed("POST", "/api/state")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/workflows/Spec_First/runs")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/workflows/../runs")).toBe(false);
    expect(allowed("POST", "/api/projects/my-app/chats/search?q=login")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/chats/search")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/chats/search?q=a&archived=1")).toBe(false);
    expect(allowed("GET", "/api/agents")).toBe(false);
    expect(allowed("POST", "/api/ledger")).toBe(false);
    expect(allowed("GET", "/api/ledger/limit")).toBe(false);
    expect(allowed("POST", "/api/inventory?project=my-app")).toBe(false);
    expect(allowed("GET", "/api/inventory/other")).toBe(false);
    expect(allowed("POST", "/api/workflows")).toBe(false);
    expect(allowed("GET", "/api/workflows/save")).toBe(false);
    expect(allowed("POST", "/api/workflows/delete")).toBe(false);
    expect(allowed("POST", "/api/roles")).toBe(false);
    expect(allowed("POST", "/api/roles/delete")).toBe(false);
    expect(allowed("GET", "/api/workflows/schema?x=1")).toBe(false);
    expect(allowed("POST", "/api/memory")).toBe(false);
    expect(allowed("POST", "/api/memory/add")).toBe(true);
    expect(allowed("GET", "/api/memory/add")).toBe(false);
    expect(allowed("GET", "/api/memory/edit")).toBe(false);
    expect(allowed("POST", "/api/memory/edit?x=1")).toBe(false);
    expect(allowed("GET", "/api/memory?q=a#b")).toBe(false);
    expect(allowed("GET", "/api/memory?q=../x")).toBe(false);
    expect(allowed("POST", "/api/agents/fix-login-3f2a/remove")).toBe(false);
    expect(allowed("POST", "/api/agents/fix-login-3f2a/events")).toBe(false);
    expect(allowed("GET", "/api/agents/fix-login-3f2a/inbox")).toBe(false);
    // The composer reads a patch, never a file's content, and only by a path.
    expect(allowed("GET", "/api/agents/fix-login-3f2a/code/file?path=a.md")).toBe(false);
    expect(allowed("GET", "/api/agents/fix-login-3f2a/code/patch")).toBe(false);
    expect(allowed("GET", "/api/agents/fix-login-3f2a/code/patch?path=a&x=1")).toBe(false);
    expect(allowed("GET", "/api/agents/fix-login-3f2a/code/patch?path=..%2Fx")).toBe(false);
    expect(allowed("GET", "/api/agents/fix-login-3f2a/events?tail=1")).toBe(false);
    expect(allowed("POST", "/api/projects")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/provider")).toBe(false);
    expect(allowed("GET", "/api/settings")).toBe(false);
    expect(allowed("POST", "/api/settings?project=my-app")).toBe(false);
    expect(allowed("POST", "/api/teams/fix-login-3f2a/messages")).toBe(false);
    expect(allowed("GET", "/api/teams/fix-login-3f2a/messages?x=1")).toBe(false);
    // The chat's actions, the list's search and a start only.
    expect(allowed("POST", "/api/projects/my-app/chats?x=1")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/chats/fix-login-3f2a/snapshots")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/chats/fix-login-3f2a/apply")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/chats/fix-login-3f2a/delete")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/chats?archived=1&x=1")).toBe(false);
    expect(allowed("GET", "/api/projects/my-app/chats/fix-login-3f2a/record?limit=1000")).toBe(false);
    expect(allowed("GET", "/api/projects/a/b/chats")).toBe(false);
    expect(allowed("GET", "/api/projects/../chats")).toBe(false);
    expect(allowed("GET", "/api/decisions/12/answer")).toBe(false);
    expect(allowed("POST", "/api/decisions/x/answer")).toBe(false);
    expect(allowed("POST", "/api/decisions/12/withdraw")).toBe(false);
    expect(allowed("GET", "/api/decisions/12/plan?all=1")).toBe(false);
    expect(allowed("POST", "/api/agents/../settings/stop")).toBe(false);
    expect(allowed("POST", "/api/agents/a/stop?x=1")).toBe(false);
    expect(allowed("GET", "/api/state#x")).toBe(false);
    expect(allowed("DELETE", "/api/agents")).toBe(false);
  });
});

describe("SseParser", () => {
  it("parses frames split across chunks, and skips comments", () => {
    const parser = new SseParser();
    expect(parser.push("retry: 2000\n\nid: ab\nevent: st")).toEqual([
      { event: "message", data: "", id: null, retry: 2000 },
    ]);
    expect(parser.push('ate\ndata: {"a":1}\n\n: keepalive\n\n')).toEqual([
      { event: "state", data: '{"a":1}', id: "ab", retry: null },
    ]);
  });

  it("joins data lines and accepts CRLF line ends", () => {
    const parser = new SseParser();
    expect(parser.push("event: state\r\ndata: one\r\ndata: two\r\n\r\n")).toEqual([
      { event: "state", data: "one\ntwo", id: null, retry: null },
    ]);
  });
});

interface Sent {
  url: string;
  init: RequestInit;
}

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** A response whose body streams the chunks, then ends (or stays open with `hold`). */
function stream(chunks: string[], hold = false): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      if (!hold) controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function fakeDeps(answer: (sent: Sent) => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const sleeps: number[] = [];
  const deps: AgentdDeps = {
    fetch: async (url, init = {}) => {
      const entry = { url: String(url), init };
      sent.push(entry);
      return answer(entry);
    },
    sleep: (ms) => {
      sleeps.push(ms);
      return new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
  return { deps, sent, sleeps };
}

describe("AgentdClient.addProject", () => {
  it("registers a repository, with a name only when one is given, and passes on a refusal", async () => {
    const { deps, sent } = fakeDeps(() => reply(200, { name: "my-app" }));
    const client = new AgentdClient(deps, BASE);
    await client.addProject("/src/my-app");
    await client.addProject("/src/my-app", "my-app-2");
    expect(sent.map((entry) => entry.url)).toEqual(Array(2).fill(`${BASE}/api/projects`));
    expect(sent.map((entry) => JSON.parse(String(entry.init.body)))).toEqual([
      { path: "/src/my-app" },
      { path: "/src/my-app", name: "my-app-2" },
    ]);
    const refused = fakeDeps(() => reply(400, { error: "project 'my-app' already exists" }));
    await expect(new AgentdClient(refused.deps, BASE).addProject("/src/my-app")).rejects.toThrow(
      "project 'my-app' already exists",
    );
  });
});

describe("AgentdClient take-over", () => {
  it("takes over and hands back through agentd's routes", async () => {
    const { deps, sent } = fakeDeps((entry) =>
      entry.url.endsWith("/takeover")
        ? reply(200, { argv: ["claude", "--resume", "s-1"], cwd: "/w/a" })
        : reply(200, { handed_back: true }),
    );
    const client = new AgentdClient(deps, BASE);

    await expect(client.takeOver("fix-login-3f2a")).resolves.toEqual({
      argv: ["claude", "--resume", "s-1"],
      cwd: "/w/a",
    });
    await client.handBack("fix-login-3f2a");

    expect(sent.map((entry) => entry.url)).toEqual([
      `${BASE}/api/agents/fix-login-3f2a/takeover`,
      `${BASE}/api/agents/fix-login-3f2a/handback`,
    ]);
    expect(sent[0].init.headers).toMatchObject({ Origin: BASE });
  });

  it("asks for the variables of the agent's chat", async () => {
    const { deps, sent } = fakeDeps(() => reply(200, { env: { PORT: "20000", odd: 1 } }));
    const env = await new AgentdClient(deps, BASE).environment("fix-login-3f2a");
    expect(env).toEqual({ PORT: "20000" });
    expect(sent[0].url).toBe(`${BASE}/api/agents/fix-login-3f2a/environment`);
    expect(allowed("POST", "/api/agents/fix-login-3f2a/environment")).toBe(false);
  });

  it("passes on a refusal and checks what comes back", async () => {
    const refused = fakeDeps(() => reply(400, { error: "a turn is running" }));
    await expect(new AgentdClient(refused.deps, BASE).takeOver("a-1")).rejects.toThrow(
      "a turn is running",
    );
    const odd = fakeDeps(() => reply(200, { argv: "claude", cwd: "/w" }));
    await expect(new AgentdClient(odd.deps, BASE).takeOver("a-1")).rejects.toThrow(
      "no command",
    );
  });

  it("refuses an id that is not an agent's", async () => {
    const { deps, sent } = fakeDeps(() => reply(200, {}));
    await expect(new AgentdClient(deps, BASE).takeOver("../settings")).rejects.toThrow(
      "not an agent id",
    );
    expect(sent).toEqual([]);
  });

  it("is not a route the renderer may call", () => {
    expect(allowed("POST", "/api/agents/fix-login-3f2a/takeover")).toBe(false);
    expect(allowed("POST", "/api/agents/fix-login-3f2a/handback")).toBe(false);
  });
});

describe("AgentdClient.call", () => {
  it("posts JSON with an Origin that agentd's LocalOnly check accepts", async () => {
    const { deps, sent } = fakeDeps(() => reply(200, { stopped_runs: 1 }));
    const client = new AgentdClient(deps, BASE);
    await expect(client.call("POST", "/api/agents/a-1/stop")).resolves.toEqual({
      stopped_runs: 1,
    });
    expect(sent[0].url).toBe(`${BASE}/api/agents/a-1/stop`);
    expect(sent[0].init.method).toBe("POST");
    expect(sent[0].init.body).toBe("{}");
    expect(sent[0].init.headers).toMatchObject({
      "Content-Type": "application/json",
      Origin: BASE,
    });
  });

  it("sends the owner's secret it was given, and none without one", async () => {
    const { deps, sent } = fakeDeps(() => reply(200, {}));
    await new AgentdClient(deps, BASE, "s3cret").call("POST", "/api/decisions/7/answer", { answer: 1 });
    await new AgentdClient(deps, BASE).call("POST", "/api/decisions/7/answer", { answer: 1 });
    expect(sent[0].init.headers).toMatchObject({ [OWNER_HEADER]: "s3cret" });
    expect(Object.keys(sent[1].init.headers as object)).not.toContain(OWNER_HEADER);
  });

  it("sends a GET without a body", async () => {
    const { deps, sent } = fakeDeps(() => reply(200, { projects: [] }));
    await new AgentdClient(deps, BASE).call("GET", "/api/state");
    expect(sent[0].init.method).toBe("GET");
    expect(sent[0].init.body).toBeUndefined();
  });

  it("throws agentd's error message", async () => {
    const { deps } = fakeDeps(() => reply(400, { error: "'task' is required" }));
    await expect(new AgentdClient(deps, BASE).call("POST", "/api/agents", {})).rejects.toThrow(
      "'task' is required",
    );
  });

  it("says a failure without a message in plain words, never its status", async () => {
    const said = async (status: number, body: string) => {
      const { deps } = fakeDeps(() => new Response(body, { status }));
      return new AgentdClient(deps, BASE).call("GET", "/api/state").then(String, (e: Error) => e.message);
    };
    // A service from before the route answers as Starlette does (issue #664).
    expect(await said(404, "Not Found")).toBe(
      "The service is older than this app. Restart the service, then try again.",
    );
    expect(await said(500, "Internal Server Error")).toBe("The service had an error. Try again.");
    expect(await said(502, "{}")).toBe("The service had an error. Try again.");
  });

  it("refuses a route outside the allowlist without sending it", async () => {
    const { deps, sent } = fakeDeps(() => reply(200, {}));
    await expect(new AgentdClient(deps, BASE).call("POST", "/api/projects", {})).rejects.toThrow(
      "not allowed: POST /api/projects",
    );
    expect(sent).toEqual([]);
  });

  it("writes a folder's settings, never yours", async () => {
    const { deps, sent } = fakeDeps(() => reply(200, {}));
    const client = new AgentdClient(deps, BASE);
    for (const body of [{ data: {} }, { project: "", data: {} }, { project: null }, null]) {
      await expect(client.call("POST", "/api/settings", body)).rejects.toThrow(
        "not allowed: POST /api/settings",
      );
    }
    expect(sent).toEqual([]);
    await client.call("POST", "/api/settings", { project: "my-app", data: {} });
    expect(sent).toHaveLength(1);
  });

  it("changes the budget of a folder only", async () => {
    const { deps, sent } = fakeDeps(() => reply(200, {}));
    const client = new AgentdClient(deps, BASE);
    for (const path of ["/api/budgets", "/api/budgets/remove"]) {
      await expect(client.call("POST", path, { amount_usd: 5 })).rejects.toThrow("not allowed");
      await client.call("POST", path, { project: "my-app", amount_usd: 5 });
    }
    expect(sent).toHaveLength(2);
    expect(allowed("GET", "/api/usage?since=2026-12-14")).toBe(true);
    expect(allowed("GET", "/api/usage?since=2026-12-14&project=x")).toBe(false);
  });

  it("turns only the switches Settings shows, not the consent to spend credits", async () => {
    const { deps, sent } = fakeDeps(() => reply(200, {}));
    const client = new AgentdClient(deps, BASE);
    for (const body of [{ key: "fable_usage_credits", on: true }, { key: "lead" }, {}, null]) {
      await expect(client.call("POST", "/api/settings/switch", body)).rejects.toThrow("not allowed");
    }
    expect(sent).toEqual([]);
    await client.call("POST", "/api/settings/switch", { key: "keep_awake", on: false });
    await client.call("POST", "/api/settings/switch", { key: "attribution", on: true });
    expect(sent).toHaveLength(2);
  });

  it("says when agentd does not answer", async () => {
    const { deps } = fakeDeps(() => {
      throw new TypeError("fetch failed");
    });
    await expect(new AgentdClient(deps, BASE).call("GET", "/api/state")).rejects.toThrow(
      "The service can't be reached.",
    );
  });
});

describe("AgentdClient.live", () => {
  it("passes on each state and resumes after a dropped stream with Last-Event-ID", async () => {
    const answers = [
      () => stream(['retry: 500\n\nid: d1\nevent: state\ndata: {"n":1}\n\n']),
      () => {
        throw new TypeError("fetch failed");
      },
      () => stream(['id: d2\nevent: state\ndata: {"n":2}\n\n'], true),
    ];
    const { deps, sent, sleeps } = fakeDeps(() => answers[sent.length - 1]());
    const states: unknown[] = [];
    const stop = new AgentdClient(deps, BASE).live((state) => states.push(state));
    await expect.poll(() => states.length).toBe(2);
    stop();

    expect(states).toEqual([{ n: 1 }, { n: 2 }]);
    expect(sent.map((s) => s.url)).toEqual([
      `${BASE}/api/live`,
      `${BASE}/api/live`,
      `${BASE}/api/live`,
    ]);
    expect(sent[0].init.headers).toEqual({});
    expect(sent[1].init.headers).toEqual({ "Last-Event-ID": "d1" });
    // The server's retry, then twice it after a failed reconnect.
    expect(sleeps).toEqual([500, 1000]);
  });

  it("ignores frames that are not state or not JSON", async () => {
    const frames = [
      'event: events\ndata: {"x":1}\n\n',
      "event: state\ndata: {bad\n\n",
      "event: state\ndata: 3\n\n",
    ];
    const { deps } = fakeDeps(() => stream(frames, true));
    const states: unknown[] = [];
    const stop = new AgentdClient(deps, BASE).live((state) => states.push(state));
    await expect.poll(() => states.length).toBe(1);
    stop();
    expect(states).toEqual([3]);
  });

  it("stops reading when stopped", async () => {
    const { deps, sent } = fakeDeps((entry) => {
      expect(entry.init.signal).toBeInstanceOf(AbortSignal);
      return stream([], true);
    });
    const stop = new AgentdClient(deps, BASE).live(() => {});
    await expect.poll(() => sent.length).toBe(1);
    stop();
    expect(sent[0].init.signal?.aborted).toBe(true);
  });
});

describe("AgentdClient.agentEvents", () => {
  const events = (agent: string, rows: string) =>
    `event: events\ndata: {"agent_id":"${agent}","events":${rows}}\n\n`;

  it("passes on the agent's new events and resumes after the last one", async () => {
    const answers = [
      () =>
        stream([
          'id: d1\nevent: state\ndata: {"n":1}\n\n',
          events("fix-login-3f2a", '[{"id":7},{"id":8}]'),
        ]),
      () => stream([events("fix-login-3f2a", '[{"id":9}]')], true),
    ];
    const { deps, sent, sleeps } = fakeDeps(() => answers[sent.length - 1]());
    const batches: unknown[][] = [];
    const stop = new AgentdClient(deps, BASE).agentEvents("fix-login-3f2a", 6, (rows) =>
      batches.push(rows),
    );
    await expect.poll(() => batches.length).toBe(2);
    stop();

    expect(batches).toEqual([[{ id: 7 }, { id: 8 }], [{ id: 9 }]]);
    expect(sent.map((s) => s.url)).toEqual([
      `${BASE}/api/live?agent=fix-login-3f2a&after=6`,
      `${BASE}/api/live?agent=fix-login-3f2a&after=8`,
    ]);
    // It resumes from the last event, never from a state's id.
    expect(sent[1].init.headers).toEqual({});
    expect(sleeps).toEqual([2000]);
  });

  it("skips frames that are not this agent's events", async () => {
    const frames = [
      events("other-0000", '[{"id":1}]'),
      "event: events\ndata: {bad\n\n",
      events("fix-login-3f2a", '"no"'),
      events("fix-login-3f2a", '[{"id":2}]'),
    ];
    const { deps } = fakeDeps(() => stream(frames, true));
    const batches: unknown[][] = [];
    const stop = new AgentdClient(deps, BASE).agentEvents("fix-login-3f2a", 0, (rows) =>
      batches.push(rows),
    );
    await expect.poll(() => batches.length).toBe(1);
    stop();
    expect(batches).toEqual([[{ id: 2 }]]);
  });

  it("refuses an id that is not an agent's, or a cursor that is not an event id", () => {
    const { deps, sent } = fakeDeps(() => stream([], true));
    const client = new AgentdClient(deps, BASE);
    expect(() => client.agentEvents("../state", 0, () => {})).toThrow("not an agent id");
    expect(() => client.agentEvents("fix-login-3f2a", -1, () => {})).toThrow("not an event id");
    expect(() => client.agentEvents("fix-login-3f2a", 1.5, () => {})).toThrow("not an event id");
    expect(sent).toEqual([]);
  });
});

describe("AgentdClient.chat", () => {
  const frame = (event: string, data: unknown) =>
    `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

  it("passes on the chat's record and checklists, and opens a dropped stream again", async () => {
    const chat_id = "fix-login-3f2a";
    const first = { chat_id, entries: [{ id: 7 }], more: false };
    const changed = { chat_id, entries: [{ id: 7, ok: true }] };
    const lists = { chat_id, checklists: [] };
    const answers = [
      () =>
        stream([
          'id: d1\nevent: state\ndata: {"n":1}\n\n',
          frame("record", { ...first, chat_id: "other-0000" }),
          "event: record\ndata: {bad\n\n",
          "event: record\ndata: null\n\n",
          frame("checklists", lists),
          frame("record", first),
          frame("record", changed),
        ]),
      () => stream([frame("record", first)], true),
    ];
    const { deps, sent, sleeps } = fakeDeps(() => answers[sent.length - 1]());
    const pushes: unknown[] = [];
    const stop = new AgentdClient(deps, BASE).chat(chat_id, (push) => pushes.push(push));
    await expect.poll(() => pushes.length).toBe(4);
    stop();

    expect(pushes).toEqual([
      { event: "checklists", data: lists },
      { event: "record", data: first },
      { event: "record", data: changed },
      { event: "record", data: first },
    ]);
    const url = `${BASE}/api/live?chat=fix-login-3f2a`;
    expect(sent.map((s) => s.url)).toEqual([url, url]);
    expect(sleeps).toEqual([2000]);
  });

  it("refuses an id that is not a chat's", () => {
    const { deps, sent } = fakeDeps(() => stream([], true));
    expect(() => new AgentdClient(deps, BASE).chat("../state", () => {})).toThrow("not a chat id");
    expect(sent).toEqual([]);
  });
});
