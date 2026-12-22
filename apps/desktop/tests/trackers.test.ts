// A project's trackers (src/main/trackers.ts), with local issues on disk and a fake GitHub.

import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ForgeAuthError, type TrackedIssue, TrackerUnreachableError } from "@openfleet/forge";
import type { WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createIssueHandler, ISSUE_STATUS_PATH, issueToken } from "../src/main/issueBridge";
import {
  chatOf,
  type GitHubSource,
  parseKey,
  parseSettings,
  type TrackerDeps,
  Trackers,
} from "../src/main/trackers";
import { serveTrackers } from "../src/main/trackersIpc";

const STATE = {
  projects: [
    {
      name: "my-app",
      agents: [
        { id: "issue-12-1a2b", parent_id: null },
        { id: "worker-3c4d", parent_id: "issue-12-1a2b" },
      ],
    },
  ],
};
const LEAD = ["issue-12-1a2b"];

let root: string;
let project: string;
let origin: string;
let github: Map<string, string>;
let down: boolean;
let signedIn: boolean;
let started: number;
let changed: string[];

const issue = (key: string): TrackedIssue => ({
  key,
  title: `Issue ${key}`,
  body: "",
  state: "open",
  status: github.get(key) ?? null,
  labels: [],
  assignees: [],
  milestone: null,
  parent: null,
  subIssues: null,
  createdAt: "2026-11-02T09:15:00Z",
  updatedAt: "2026-11-02T09:15:00Z",
  url: `https://github.com/my-org/my-app/issues/${key}`,
});

const reach = () => {
  if (down) throw new TrackerUnreachableError("GitHub can't be reached.");
};

const source: GitHubSource = {
  kind: "github",
  statuses: async () => ["Open", "Closed"],
  async list() {
    reach();
    return { issues: [...github.keys()].map(issue), warnings: [] };
  },
  get: async (key) => (reach(), issue(key)),
  async setStatus(key, status) {
    reach();
    github.set(key, status);
    return issue(key);
  },
  create: () => Promise.reject(new Error("unused")),
  comments: async () => [],
  comment: () => Promise.reject(new Error("unused")),
  subIssues: async () => [],
  quota: () => null,
  projectFields: async () => [],
};

const deps: TrackerDeps = {
  now: () => Date.parse("2026-11-02T09:15:00Z"),
  later: () => {
    started += 1;
    return () => {};
  },
  async run() {
    if (origin === "") throw new Error("no remote");
    return `${origin}\n`;
  },
  async github() {
    if (!signedIn) throw new ForgeAuthError("Sign in with `gh auth login`.");
    return source;
  },
  changed: (path) => changed.push(path),
};

const make = () => new Trackers(join(root, "home"), deps);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "trackers-"));
  project = join(root, "my-app");
  await mkdir(project);
  origin = "git@github.com:my-org/my-app.git";
  github = new Map([["12", "Open"]]);
  down = false;
  signedIn = true;
  started = 0;
  changed = [];
});

// Retried: a change's last save may still be on its way.
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));

describe("Trackers", () => {
  it("shows GitHub's and the project's own issues together", async () => {
    const trackers = make();
    await trackers.create(project, "local", { title: "Darker theme" });
    await trackers.refresh(project);
    const state = await trackers.state(project);
    expect(state.issues.map(({ source, key, status }) => [source, key, status])).toEqual([
      ["github", "12", "Open"],
      ["local", "T-1", "Backlog"],
    ]);
    expect(state.sources.map(({ source, agentsWrite }) => [source, agentsWrite])).toEqual([
      ["github", false],
      ["local", true],
    ]);
    expect(changed).toContain(project);
  });

  it.each([
    ["no remote", ""],
    ["another host", "https://gitlab.com/my-org/my-app.git"],
  ])("has only local issues with %s", async (_what, url) => {
    origin = url;
    const state = await make().state(project);
    expect(state.sources.map(({ source }) => source)).toEqual(["local"]);
    expect(state.problem).toBeNull();
  });

  it("says why GitHub is missing, and finds a sign-in made since", async () => {
    signedIn = false;
    const trackers = make();
    expect((await trackers.state(project)).problem).toBe("Sign in with `gh auth login`.");
    await expect(trackers.setStatus(project, "github", "12", "Closed")).rejects.toThrow("Sign in");
    signedIn = true;
    await trackers.refresh(project);
    expect((await trackers.state(project)).issues.map(({ key }) => key)).toEqual(["12"]);
  });

  it("reads again and again only while the window is open", async () => {
    const trackers = make();
    await trackers.refresh(project);
    expect(started).toBe(0);
    await trackers.watch(project);
    await trackers.refresh(project);
    expect(started).toBeGreaterThan(0);
    await trackers.unwatch(project);
    started = 0;
    await trackers.refresh(project);
    expect(started).toBe(0);
  });

  it("follows its settings: GitHub off, and the project's own columns", async () => {
    const trackers = make();
    await trackers.saveSettings(project, { github: { on: false }, columns: ["Todo", "Shipped"] });
    const { sources, issues } = await trackers.state(project);
    expect(sources.map(({ source }) => source)).toEqual(["local"]);
    expect(issues).toEqual([]);
    expect((await trackers.create(project, "local", { title: "One" })).status).toBe("Todo");
    expect(await make().loadSettings(project)).toEqual(await trackers.loadSettings(project));
  });

  it("keeps a change that waits when the app quits", async () => {
    const first = make();
    await first.refresh(project);
    down = true;
    expect(await first.setStatus(project, "github", "12", "Closed")).toBe("waiting");
    down = false;
    await expect.poll(() => readdir(join(root, "home", "desktop", "issue-changes"))).toHaveLength(1);
    await expect
      .poll(async () => {
        await make().refresh(project);
        return github.get("12");
      })
      .toBe("Closed");
  });

  it("keeps a change that waits through a change of the settings", async () => {
    const trackers = make();
    await trackers.refresh(project);
    down = true;
    await trackers.setStatus(project, "github", "12", "Closed");
    await trackers.saveSettings(project, { github: { agentsWrite: true } });
    down = false;
    await trackers.refresh(project);
    expect(github.get("12")).toBe("Closed");
  });

  it("keeps a chat's link once, also when its tracker is turned off", async () => {
    const trackers = make();
    await trackers.refresh(project);
    await trackers.linkHostIssue(project, "12", LEAD[0]);
    await trackers.linkHostIssue(project, "12", LEAD[0]);
    await trackers.saveSettings(project, { github: { on: false } });
    expect((await trackers.state(project)).links).toEqual([
      { source: "github", key: "12", url: issue("12").url, chat: LEAD[0] },
    ]);
  });
});

describe("a status set by an agent", () => {
  const allow = { github: { agentsWrite: true } };

  it("changes its chat's issue once the owner allowed it", async () => {
    const trackers = make();
    await trackers.linkHostIssue(project, "12", LEAD[0]);
    await expect(trackers.setByAgent(project, LEAD, null, "Closed")).rejects.toThrow(
      "the owner hasn't allowed agents to change statuses in GitHub",
    );
    expect(github.get("12")).toBe("Open");
    await trackers.saveSettings(project, allow);
    expect(await trackers.setByAgent(project, LEAD, null, "Closed")).toEqual({
      issue: "#12",
      status: "Closed",
    });
    expect(github.get("12")).toBe("Closed");
  });

  it("changes a local issue it names", async () => {
    const trackers = make();
    await trackers.create(project, "local", { title: "Darker theme" });
    expect(await trackers.setByAgent(project, [], "t-1", "in progress")).toEqual({
      issue: "T-1",
      status: "In progress",
    });
    await trackers.saveSettings(project, { local: { agentsWrite: false } });
    await expect(trackers.setByAgent(project, [], "T-1", "Done")).rejects.toThrow("hasn't allowed");
  });

  it("says that a change waits", async () => {
    const trackers = make();
    await trackers.saveSettings(project, allow);
    await trackers.refresh(project);
    down = true;
    const answer = await trackers.setByAgent(project, LEAD, "#12", "Closed");
    expect(answer.note).toContain("can't be reached now");
  });

  it("asks which issue when none or several are linked, or the key is no issue's", async () => {
    const trackers = make();
    await expect(trackers.setByAgent(project, LEAD, null, "Done")).rejects.toThrow("no issue is linked");
    await trackers.link(project, { source: "local", key: "T-1", url: null, chat: LEAD[0] });
    await trackers.linkHostIssue(project, "12", LEAD[0]);
    await expect(trackers.setByAgent(project, LEAD, null, "Done")).rejects.toThrow("T-1, #12; name one");
    await expect(trackers.setByAgent(project, LEAD, "../x", "Done")).rejects.toThrow("isn't an issue's key");
  });
});

describe("what comes from outside", () => {
  it("reads settings with defaults for what is missing or wrong", () => {
    const defaults = parseSettings(null);
    expect(defaults.github).toEqual({ on: true, agentsWrite: false, status: null });
    expect(defaults.local.agentsWrite).toBe(true);
    expect(parseSettings({ github: { agentsWrite: "yes", status: { projectId: "P" } }, columns: [" ", 3] })).toEqual(
      defaults,
    );
    expect(parseSettings({ columns: ["A", " A ", "B"] }).columns).toEqual(["A", "B"]);
  });

  it("tells a key's tracker", () => {
    expect(parseKey("#12")).toEqual({ source: "github", key: "12" });
    expect(parseKey("t-3")).toEqual({ source: "local", key: "T-3" });
    expect(parseKey("ENG-3")).toBeNull();
  });

  it("finds the agents above an agent", () => {
    expect(chatOf(STATE, "worker-3c4d")).toEqual(["worker-3c4d", "issue-12-1a2b"]);
    expect(chatOf(STATE, "ghost-1234")).toEqual([]);
  });

  it("serves a window its own folder's trackers, and answers a failure as a value", async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
    const ipc = { handle: (name: string, work: never) => void handlers.set(name, work) };
    let folder: string | null = project;
    serveTrackers(ipc, make(), () => folder);
    const call = (name: string, ...args: unknown[]) =>
      handlers.get(`issues:${name}`)!({ sender: {} as WebContents }, ...args);
    expect(await call("create", "local", { title: "One" })).toMatchObject({ ok: true, data: { key: "T-1" } });
    expect(await call("setStatus", "local", "T-1", "Done")).toEqual({ ok: true, data: "saved" });
    expect(await call("setStatus", "jira", "T-1", "Done")).toEqual({ ok: false, error: "not an issue source" });
    expect(await call("create", "local", {})).toEqual({ ok: false, error: "needs a title" });
    folder = null;
    expect(await call("state")).toEqual({ ok: false, error: "Open a folder first." });
  });
});

describe("the agents' endpoint", () => {
  const SECRET = "test-secret";
  const AGENT = "fix-login-3f2a";
  // The same vector is in services/agentd/tests/test_issues.py: the two must agree.
  const VECTOR = "2b7661e19330fed6d23f3b304f1b96d18882acd523f49f3ef89893482ac075c0";
  let server: Server;
  let asked: unknown[];

  beforeEach(async () => {
    asked = [];
    server = createServer(
      createIssueHandler(async (...args) => {
        asked.push(args);
        if (args[2] === "Doing") throw new Error("There is no such status.");
        return { issue: "#12", status: args[2] };
      }, SECRET),
    );
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  });

  afterEach(() => new Promise((done) => server.close(done)));

  const post = async (body: unknown, headers: Record<string, string> = {}) => {
    const { port } = server.address() as AddressInfo;
    const reply = await fetch(`http://127.0.0.1:${port}${ISSUE_STATUS_PATH}`, {
      method: "POST",
      headers: { "x-openfleet-agent": AGENT, authorization: `Bearer ${VECTOR}`, ...headers },
      body: JSON.stringify(body),
    });
    return [reply.status, await reply.json()];
  };

  it("signs as the service does", () => {
    expect(issueToken(SECRET, AGENT)).toBe(VECTOR);
  });

  it("passes a signed agent's change on, and answers with what came of it", async () => {
    expect(await post({ issue: null, status: "Done" })).toEqual([200, { issue: "#12", status: "Done" }]);
    expect(await post({ issue: "12", status: "Doing" })).toEqual([409, { error: "There is no such status." }]);
    expect(asked).toEqual([
      [AGENT, null, "Done"],
      [AGENT, "12", "Doing"],
    ]);
  });

  it("refuses another agent's token, a page in a browser and a body it can't use", async () => {
    expect((await post({ status: "Done" }, { "x-openfleet-agent": "other-1a2b" }))[0]).toBe(401);
    expect((await post({ status: "Done" }, { origin: "https://example.com" }))[0]).toBe(403);
    expect((await post({ status: 3 }))[0]).toBe(400);
    expect((await post(null))[0]).toBe(400);
    expect(asked).toEqual([]);
  });
});
