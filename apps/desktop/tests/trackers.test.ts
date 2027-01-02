// A project's trackers (src/main/trackers.ts), with local issues on disk and a fake GitHub.

import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ForgeAuthError,
  type IssueTracker,
  type TrackedIssue,
  TrackerUnreachableError,
} from "@openfleet/forge";
import type { WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createIssueHandler, ISSUE_STATUS_PATH, issueToken } from "../src/main/issueBridge";
import { LayoutStore } from "../src/main/layouts";
import {
  chatOf,
  columnOf,
  type GitHubSource,
  keyedLinear,
  mergeLinked,
  parseKey,
  parseSettings,
  placeByName,
  type TrackerDeps,
  Trackers,
} from "../src/main/trackers";
import { serveLinearKey, serveTrackers } from "../src/main/trackersIpc";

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
/** The lead's chat works on GitHub issue #12. */
const LEAD_ON_12 = {
  source: "github",
  key: "12",
  url: "https://github.com/my-org/my-app/issues/12",
  chat: LEAD[0],
} as const;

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

const unused = () => Promise.reject(new Error("unused"));
/** What only issue actions use (issue-actions.test.ts). */
const writes = {
  about: async () => ({ public: false, enabled: true, labels: null }),
  update: unused,
  addSubIssue: unused,
  addBlocker: unused,
};

const source: GitHubSource = {
  kind: "github",
  ...writes,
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
  me: async () => "dev-one",
  quota: () => null,
  projectFields: async () => [],
};

/** Team ENG's states, and its one issue's, which is linked to GitHub's 12. */
let states: string[];
let linearStatus: string;
let linearKey: boolean;

const linearIssue = (): TrackedIssue => ({
  ...issue("12"),
  key: "ENG-1",
  title: "Issue ENG-1",
  status: linearStatus,
  url: "https://linear.app/my-team/issue/ENG-1/issue",
  links: ["https://github.com/my-org/my-app/issues/12"],
});

const linear: IssueTracker = {
  kind: "linear",
  ...writes,
  statuses: async () => states,
  list: async () => ({ issues: [linearIssue()], warnings: [] }),
  get: async () => linearIssue(),
  async setStatus(_key, status) {
    linearStatus = status;
    return linearIssue();
  },
  create: () => Promise.reject(new Error("unused")),
  comments: async () => [],
  comment: () => Promise.reject(new Error("unused")),
  subIssues: async () => [],
  me: async () => "Dev One",
  quota: () => null,
};

const deps: TrackerDeps = {
  now: () => Date.parse("2026-11-02T09:15:00Z"),
  later: () => {
    started += 1;
    return () => {};
  },
  async run(args) {
    if (args.length === 1) return origin === "" ? "" : "origin\n"; // `git remote`
    if (origin === "") throw new Error("no remote");
    return `${origin}\n`;
  },
  async github() {
    if (!signedIn) throw new ForgeAuthError("Sign in with `gh auth login`.");
    return source;
  },
  async linear(team) {
    if (!linearKey) throw new ForgeAuthError("No Linear API key.");
    expect(team).toBe("ENG");
    return linear;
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
  states = ["Backlog", "Todo", "In Progress", "Done"];
  linearStatus = "Todo";
  linearKey = true;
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
    expect(state.sources.map(({ source, agentsWrite, me }) => [source, agentsWrite, me])).toEqual([
      ["github", false, "dev-one"],
      ["local", true, null],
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
    expect(state.problems).toEqual({ github: null, linear: null });
  });

  it("says why GitHub is missing, and finds a sign-in made since", async () => {
    signedIn = false;
    const trackers = make();
    expect((await trackers.state(project)).problems.github).toBe("Sign in with `gh auth login`.");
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
    await trackers.link(project, LEAD_ON_12);
    await trackers.link(project, LEAD_ON_12);
    await trackers.saveSettings(project, { github: { on: false } });
    expect((await trackers.state(project)).links).toEqual([
      { source: "github", key: "12", url: issue("12").url, chat: LEAD[0] },
    ]);
  });
});

describe("a Linear team", () => {
  const team = { linear: { on: true, team: "ENG" } };

  it("is off until a team is chosen, and says what is missing", async () => {
    const trackers = make();
    expect((await trackers.state(project)).sources.map(({ source }) => source)).toEqual(["github", "local"]);
    await trackers.saveSettings(project, { linear: { on: true } });
    expect((await trackers.state(project)).problems.linear).toBe("Choose the Linear team whose issues to show.");
    linearKey = false;
    await trackers.saveSettings(project, team);
    expect((await trackers.state(project)).problems.linear).toBe("No Linear API key.");
    linearKey = true;
    await trackers.refresh(project);
    const state = await trackers.state(project);
    expect(state.problems).toEqual({ github: null, linear: null });
    expect(state.sources.map(({ source, scope }) => [source, scope])).toEqual([
      ["github", "github"],
      ["linear", "linear:ENG"],
      ["local", "local"],
    ]);
  });

  it("signs in again when the key is saved or forgotten", async () => {
    const trackers = make();
    await trackers.saveSettings(project, team);
    expect((await trackers.state(project)).problems).toEqual({ github: null, linear: null });
    linearKey = false;
    await trackers.linearKeyChanged();
    expect((await trackers.state(project)).problems.linear).toBe("No Linear API key.");
  });

  it("takes a new GitHub sign-in in each project with GitHub on, even one already signed in", async () => {
    const trackers = make();
    await trackers.saveSettings(project, {});
    await trackers.state(project);
    const github = vi.spyOn(deps, "github");
    try {
      await trackers.githubSignedIn();
      await trackers.state(project);
      expect(github).toHaveBeenCalledTimes(1);
      await trackers.saveSettings(project, { github: { on: false } });
      await trackers.state(project);
      await trackers.githubSignedIn();
      await trackers.state(project);
      expect(github).toHaveBeenCalledTimes(1);
    } finally {
      github.mockRestore();
    }
  });

  it("lists an issue linked in both GitHub and Linear once, with both", async () => {
    const trackers = make();
    await trackers.saveSettings(project, team);
    await trackers.refresh(project);
    const { issues, sources } = await trackers.state(project);
    // Each source says who you are in it: names differ from one to the other.
    expect(sources.map(({ source, me }) => [source, me])).toEqual([
      ["github", "dev-one"],
      ["linear", "Dev One"],
      ["local", null],
    ]);
    expect(issues).toEqual([
      expect.objectContaining({
        source: "linear",
        key: "ENG-1",
        also: [{ source: "github", key: "12", url: "https://github.com/my-org/my-app/issues/12" }],
      }),
    ]);
  });

  it("places its states on the columns of their names, then shows new ones as Unmapped", async () => {
    const trackers = make();
    await trackers.saveSettings(project, team);
    await trackers.refresh(project);
    const unmapped = async () =>
      (await trackers.state(project)).sources.find(({ source }) => source === "linear")?.unmapped;
    expect(await unmapped()).toEqual(["Todo"]);
    await expect
      .poll(async () => (await trackers.loadSettings(project)).statusColumns["linear:ENG"])
      .toEqual({ Backlog: "Backlog", "In Progress": "In progress", Done: "Done" });
    states = [...states, "QA"];
    await trackers.refresh(project);
    expect(await unmapped()).toEqual(["Todo", "QA"]);
    // The user places one; GitHub's statuses have columns of their own.
    const settings = await trackers.loadSettings(project);
    settings.statusColumns["linear:ENG"].Todo = "Ready";
    await trackers.saveSettings(project, settings);
    expect(await unmapped()).toEqual([]);
    await trackers.refresh(project);
    expect(await unmapped()).toEqual(["QA"]);
    expect((await trackers.loadSettings(project)).statusColumns.github).toEqual({});
  });

  it("lets a lead change its issue once the owner allowed it", async () => {
    const trackers = make();
    await trackers.saveSettings(project, team);
    await trackers.refresh(project);
    await expect(trackers.setByAgent(project, [], "eng-1", "Done")).rejects.toThrow(
      "the owner hasn't allowed agents to change statuses in Linear",
    );
    await trackers.saveSettings(project, { linear: { ...team.linear, agentsWrite: true } });
    expect(await trackers.setByAgent(project, [], "eng-1", "done")).toEqual({ issue: "ENG-1", status: "Done" });
    expect(linearStatus).toBe("Done");
    await expect(trackers.setByAgent(project, [], "OPS-1", "Done")).rejects.toThrow("ENG-12 on Linear");
  });

  it("signs in with the kept key, or else LINEAR_API_KEY", async () => {
    await expect(keyedLinear("ENG", async () => null, { env: {} })).rejects.toThrow(ForgeAuthError);
    const env = { LINEAR_API_KEY: " lin_api_placeholder\n" };
    expect((await keyedLinear("ENG", async () => null, { env })).kind).toBe("linear");
    expect((await keyedLinear("ENG", async () => "lin_api_kept")).kind).toBe("linear");
  });
});

describe("a folder that holds several repositories", () => {
  /** What each repository's `origin` is, and the statuses of the issues each has on GitHub. */
  let origins: Record<string, string>;
  let issues: Record<string, Map<string, string>>;
  let unreachable: string;
  let statusFields: unknown[];
  let looks: (() => void)[];
  /** Repositories where every Git run fails. */
  let broken: string[];
  /** Repositories whose tracker can't be made. */
  let refused: string[];

  const many: TrackerDeps = {
    ...deps,
    later: (_ms, work) => {
      looks.push(work);
      return () => void (looks = looks.filter((each) => each !== work));
    },
    async run(args, cwd) {
      const name = cwd.split("/").at(-1) ?? "";
      if (broken.includes(name)) throw new Error("git failed");
      const url = origins[name];
      if (args.length === 1) return url === undefined ? "" : "origin\n"; // `git remote`
      if (url === undefined) throw new Error("no remote");
      return url;
    },
    async github({ name }, status) {
      if (!signedIn) throw new ForgeAuthError("Sign in with `gh auth login`.");
      if (refused.includes(name)) throw new ForgeAuthError("gh took too long.");
      statusFields.push(status);
      const mine = issues[name];
      const reachIt = () => {
        if (unreachable === name) throw new TrackerUnreachableError(`${name} can't be reached.`);
      };
      const one = (key: string): TrackedIssue => ({
        ...issue(key),
        title: `${name} ${key}`,
        status: mine.get(key) ?? null,
        url: `https://github.com/my-org/${name}/issues/${key}`,
      });
      return {
        ...source,
        async list() {
          reachIt();
          return { issues: [...mine.keys()].map(one), warnings: [] };
        },
        get: async (key) => (reachIt(), one(key)),
        async setStatus(key, to) {
          reachIt();
          mine.set(key, to);
          return one(key);
        },
      };
    },
  };
  const makeMany = () => new Trackers(join(root, "home"), many);
  const clone = async (name: string, url = `https://github.com/my-org/${name}.git`) => {
    await mkdir(join(project, name, ".git"), { recursive: true });
    origins[name] = url;
    issues[name] ??= new Map([["12", "Open"]]);
  };
  const listed = async (trackers: Trackers) =>
    (await trackers.state(project)).issues.map(({ repo, key, status }) => [repo, key, status]);
  const ON_BOARD = {
    github: { agentsWrite: true },
    columns: ["Backlog", "Done"],
    statusColumns: { github: { Open: "Backlog", Closed: "Done" } },
  };

  beforeEach(async () => {
    origins = {};
    issues = {};
    unreachable = "";
    statusFields = [];
    looks = [];
    broken = [];
    refused = [];
    await clone("frontend");
    await clone("backend");
  });

  it("takes the issues of each on GitHub, the same number being two issues", async () => {
    await clone("infra", "https://gitlab.com/my-org/infra.git");
    await clone("frontend-wt", "git@github.com:My-Org/frontend.git"); // a worktree of frontend
    const trackers = makeMany();
    await trackers.refresh(project);
    expect(await listed(trackers)).toEqual([
      ["backend", "12", "Open"],
      ["frontend", "12", "Open"],
    ]);
    const { sources, problems } = await trackers.state(project);
    expect(sources.map(({ source, repo, scope }) => [source, repo, scope])).toEqual([
      ["github", "backend", "github"],
      ["github", "frontend", "github"],
      ["local", undefined, "local"],
    ]);
    expect(problems.github).toBeNull();
  });

  it("changes the issue of the repository named, and no other", async () => {
    const trackers = makeMany();
    await trackers.saveSettings(project, ON_BOARD);
    await trackers.refresh(project);
    await trackers.moveTo(project, "github", "12", "Done", "frontend");
    expect(await listed(trackers)).toEqual([
      ["backend", "12", "Open"],
      ["frontend", "12", "Closed"],
    ]);
    const { moves } = await trackers.state(project);
    expect(moves).toEqual([expect.objectContaining({ key: "12", repo: "frontend", to: "Done" })]);
    await expect(trackers.setStatus(project, "github", "12", "Closed")).rejects.toThrow(
      "say which repository's: backend, frontend",
    );
    await expect(trackers.get(project, "github", "12", "../other")).rejects.toThrow(
      "../other isn't a repository of this folder with GitHub issues; it has backend, frontend",
    );
  });

  it("shows the others when one can't be read, and keeps its waiting change apart", async () => {
    const trackers = makeMany();
    await trackers.refresh(project);
    unreachable = "backend";
    expect(await trackers.setStatus(project, "github", "12", "Closed", "backend")).toBe("waiting");
    issues.frontend.set("13", "Open");
    await trackers.refresh(project);
    const { sources } = await trackers.state(project);
    expect(sources.map(({ repo, error }) => [repo, error])).toEqual([
      ["backend", "backend can't be reached."],
      ["frontend", null],
      [undefined, null],
    ]);
    expect(await listed(trackers)).toContainEqual(["frontend", "13", "Open"]);
    unreachable = "";
    // Also after the app starts again.
    await expect
      .poll(async () => {
        await makeMany().refresh(project);
        return [issues.backend.get("12"), issues.frontend.get("12")];
      })
      .toEqual(["Closed", "Open"]);
  });

  it("says once that GitHub isn't signed in", async () => {
    signedIn = false;
    expect((await makeMany().state(project)).problems.github).toBe("Sign in with `gh auth login`.");
  });

  it("takes an agent's frontend#12, and a bare #12 only from the chat that works on it", async () => {
    const trackers = makeMany();
    await trackers.saveSettings(project, ON_BOARD);
    await trackers.refresh(project);
    await expect(trackers.setByAgent(project, LEAD, "#12", "Closed")).rejects.toThrow(
      "#12 may be an issue of backend or frontend; name its repository, as in backend#12",
    );
    const saved = { issue: "frontend #12", status: "Closed" };
    expect(await trackers.setByAgent(project, LEAD, "frontend#12", "Closed")).toEqual(saved);
    await trackers.link(project, { ...LEAD_ON_12, repo: "backend" });
    expect((await trackers.setByAgent(project, LEAD, "12", "Closed")).issue).toBe("backend #12");
    expect((await trackers.setByAgent(project, LEAD, null, "Open")).issue).toBe("backend #12");
    expect(await listed(trackers)).toEqual([
      ["backend", "12", "Open"],
      ["frontend", "12", "Closed"],
    ]);
    await trackers.link(project, { ...LEAD_ON_12, repo: "frontend" });
    await expect(trackers.setByAgent(project, LEAD, null, "Open")).rejects.toThrow(
      "this chat works on backend #12, frontend #12; name one",
    );
    expect((await makeMany().state(project)).links.map(({ repo }) => repo)).toEqual([
      "backend",
      "frontend",
    ]);
  });

  it("offers a Project's field only with one repository on GitHub", async () => {
    const status = { projectId: "P", fieldId: "F" };
    const trackers = makeMany();
    await trackers.saveSettings(project, { github: { status } });
    await expect(trackers.projectFields(project)).rejects.toThrow("several GitHub repositories");
    expect(statusFields).toEqual([null, null]);
    delete origins.backend;
    await trackers.refresh(project);
    expect(await trackers.projectFields(project)).toEqual([]);
    expect(statusFields.at(-1)).toEqual(status);
    // The only one needs no name, and has one.
    expect((await trackers.get(project, "github", "12")).title).toBe("frontend 12");
  });

  it("finds one cloned in while the folder is open", async () => {
    const trackers = makeMany();
    await trackers.watch(project);
    await trackers.refresh(project);
    await clone("infra");
    for (const look of [...looks]) look();
    await expect.poll(async () => (await listed(trackers)).length).toBe(3);
    await trackers.unwatch(project);
    expect(looks).toEqual([]);
  });

  const worktree = async (name: string, of: string) => {
    await mkdir(join(project, name));
    await writeFile(join(project, name, ".git"), "gitdir: elsewhere\n");
    origins[name] = origins[of];
  };
  const refusing = async (trackers: Trackers, key: string, why: string) => {
    await expect(trackers.setByAgent(project, LEAD, key, "Closed")).rejects.toThrow(why);
    expect(Object.values(issues).map((each) => each.get("12"))).toEqual(["Open", "Open"]);
  };

  it("takes no bare #12 for another repository's when the chat's can't be read", async () => {
    refused = ["backend"];
    const trackers = makeMany();
    await trackers.saveSettings(project, ON_BOARD);
    await refusing(trackers, "12", "may be an issue of backend or frontend");
    await trackers.link(project, { ...LEAD_ON_12, repo: "backend" });
    await refusing(trackers, "12", "gh took too long.");
    expect((await trackers.state(project)).problems.github).toBe("backend: gh took too long.");
    await rm(join(project, "backend"), { recursive: true });
    await trackers.refresh(project);
    await refusing(trackers, "12", "backend isn't a repository of this folder with GitHub issues");
  });

  it("counts a repository Git can't tell the origin of", async () => {
    broken = ["backend"];
    const trackers = makeMany();
    await trackers.saveSettings(project, ON_BOARD);
    await refusing(trackers, "12", "may be an issue of frontend or backend");
  });

  it("sends a waiting change to its own repository only, whatever has its directory", async () => {
    const trackers = makeMany();
    await trackers.refresh(project);
    unreachable = "frontend";
    expect(await trackers.setStatus(project, "github", "12", "Closed", "frontend")).toBe("waiting");
    unreachable = "";
    issues.site = new Map([["12", "Open"]]);
    origins.frontend = "https://github.com/my-org/site.git";
    await trackers.refresh(project);
    const shown = (await trackers.state(project)).issues.map(({ title, status }) => [title, status]);
    expect(shown).toContainEqual(["site 12", "Open"]);
    await makeMany().refresh(project);
    expect([issues.site.get("12"), issues.frontend.get("12")]).toEqual(["Open", "Open"]);
    // The repository is back, under another name.
    await clone("web", "https://github.com/my-org/frontend.git");
    await makeMany().refresh(project);
    expect([issues.site.get("12"), issues.frontend.get("12")]).toEqual(["Open", "Closed"]);
  });

  it("keeps a repository's name when a worktree sorts before it", async () => {
    const trackers = makeMany();
    await trackers.saveSettings(project, ON_BOARD);
    await trackers.link(project, { ...LEAD_ON_12, repo: "frontend" });
    await worktree("a-feature", "frontend");
    await trackers.refresh(project);
    expect((await listed(trackers)).map(([repo]) => repo)).toEqual(["backend", "frontend"]);
    // An agent may name either directory.
    const saved = await trackers.setByAgent(project, LEAD, "a-feature#12", "Closed");
    expect(saved.issue).toBe("frontend #12");
    // Another clone that sorts first gives its name to the links too.
    await rm(join(project, "a-feature"), { recursive: true });
    await clone("app", origins.frontend);
    await trackers.refresh(project);
    expect((await trackers.state(project)).links.map(({ repo }) => repo)).toEqual(["app"]);
  });

  it("keeps a repository when Git fails to tell its origin once", async () => {
    const trackers = makeMany();
    await trackers.refresh(project);
    const made = statusFields.length;
    broken = ["frontend"];
    await trackers.refresh(project);
    expect((await listed(trackers)).map(([repo]) => repo)).toEqual(["backend", "frontend"]);
    expect(statusFields.length).toBe(made); // nothing was made again
    delete origins.frontend;
    broken = [];
    await trackers.refresh(project);
    expect((await listed(trackers)).map(([repo]) => repo)).toEqual(["backend"]);
  });

  it("leaves nothing reading after its window closes, however many looked at once", async () => {
    const trackers = makeMany();
    await trackers.watch(project);
    await trackers.refresh(project);
    await clone("infra");
    for (const look of [...looks]) look();
    await Promise.all([trackers.refresh(project), trackers.refresh(project)]);
    await trackers.unwatch(project);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(looks).toEqual([]);
  });

  it("lists a Linear issue's GitHub twin with its repository", async () => {
    issues["my-app"] = new Map([["12", "Open"]]);
    await clone("my-app");
    const trackers = makeMany();
    await trackers.saveSettings(project, { linear: { on: true, team: "ENG" } });
    await trackers.refresh(project);
    const twin = (await trackers.state(project)).issues.find(({ key }) => key === "ENG-1");
    expect(twin?.also).toEqual([
      {
        source: "github",
        key: "12",
        repo: "my-app",
        url: "https://github.com/my-org/my-app/issues/12",
      },
    ]);
  });
});

describe("a status set by an agent", () => {
  const allow = { github: { agentsWrite: true } };

  it("takes the folder's own name, when it is one repository", async () => {
    const trackers = make();
    await trackers.saveSettings(project, { github: { agentsWrite: true } });
    await trackers.refresh(project);
    for (const key of ["my-app#12", "my-org/my-app#12", "12"]) {
      expect((await trackers.setByAgent(project, LEAD, key, "Closed")).issue).toBe("#12");
    }
    await expect(trackers.setByAgent(project, LEAD, "web#12", "Open")).rejects.toThrow(
      "this folder is one repository, and it isn't web; use 12",
    );
    await expect(trackers.setByAgent(project, LEAD, "##12", "Open")).rejects.toThrow(
      "##12 isn't an issue's key",
    );
  });

  it("sends a change that waited since before changes were kept by repository", async () => {
    const old = new LayoutStore(join(root, "home"), "issue-changes");
    await old.save(project, { github: [{ key: "12", status: "Closed", from: "Open" }] });
    await make().refresh(project);
    expect(github.get("12")).toBe("Closed");
  });

  it("changes its chat's issue once the owner allowed it", async () => {
    const trackers = make();
    await trackers.link(project, LEAD_ON_12);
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
    await trackers.link(project, LEAD_ON_12);
    await expect(trackers.setByAgent(project, LEAD, null, "Done")).rejects.toThrow("T-1, #12; name one");
    await expect(trackers.setByAgent(project, LEAD, "../x", "Done")).rejects.toThrow("isn't an issue's key");
  });
});

describe("the board", () => {
  const columns = ["Backlog", "In progress", "Done"];
  const board = { columns, statusColumns: { github: { Open: "Backlog", Closed: "Done" } } };

  it("puts each issue in the column of its status, and a status without one in Unmapped", async () => {
    const trackers = make();
    await trackers.saveSettings(project, board);
    github.set("13", "Triage");
    await trackers.create(project, "local", { title: "Darker theme" });
    await trackers.refresh(project);
    const state = await trackers.state(project);
    expect(state.columns).toEqual(columns);
    expect(state.issues.map(({ key, column }) => [key, column])).toEqual([
      ["12", "Backlog"],
      ["13", null],
      ["T-1", "Backlog"],
    ]);
  });

  it("moves a card with the status placed in its column, or says none is", async () => {
    const trackers = make();
    await trackers.saveSettings(project, board);
    await trackers.create(project, "local", { title: "Darker theme" });
    await trackers.refresh(project);
    expect(await trackers.moveTo(project, "github", "12", "Done")).toBe("saved");
    expect(github.get("12")).toBe("Closed");
    expect(await trackers.moveTo(project, "local", "T-1", "In progress")).toBe("saved");
    expect((await trackers.get(project, "local", "T-1")).status).toBe("In progress");
    await expect(trackers.moveTo(project, "github", "12", "In progress")).rejects.toThrow(
      "No status of GitHub is in In progress: place one there in Columns and statuses.",
    );
    await expect(trackers.moveTo(project, "github", "12", "Shipped")).rejects.toThrow(
      "There's no column Shipped.",
    );
  });

  it("lists the moves made here, the newest first, with who made them", async () => {
    const trackers = make();
    await trackers.saveSettings(project, { ...board, github: { agentsWrite: true } });
    await trackers.refresh(project);
    await trackers.link(project, LEAD_ON_12);
    await trackers.setByAgent(project, chatOf(STATE, "worker-3c4d"), null, "Closed");
    await trackers.moveTo(project, "github", "12", "Backlog");
    // The same status again moves nothing.
    await trackers.moveTo(project, "github", "12", "Backlog");
    const { moves } = await trackers.state(project);
    const at = deps.now();
    expect(moves).toEqual([
      { source: "github", key: "12", title: "Issue 12", from: "Done", to: "Backlog", status: "Open", by: "you", agent: null, at },
      { source: "github", key: "12", title: "Issue 12", from: "Backlog", to: "Done", status: "Closed", by: "agent", agent: "worker-3c4d", at },
    ]);
    expect((await make().state(project)).moves).toEqual([]);
  });

  it("takes the local issues of a renamed column along", async () => {
    const trackers = make();
    await trackers.saveSettings(project, board);
    await trackers.create(project, "local", { title: "Darker theme" });
    await trackers.create(project, "local", { title: "Lighter theme" });
    await trackers.moveTo(project, "local", "T-2", "Done");
    await trackers.saveSettings(project, { ...board, columns: ["Ideas", "In progress", "Done"] }, [
      ["Backlog", "Ideas"],
    ]);
    const { issues, moves } = await trackers.state(project);
    expect(issues.map(({ key, column }) => [key, column])).toEqual([
      ["T-1", "Ideas"],
      ["T-2", "Done"],
    ]);
    expect(moves).toHaveLength(1); // the rename moves no card on the Live list
  });

  it("lists a move that waits for its source, and not one the source overtook", async () => {
    const trackers = make();
    await trackers.saveSettings(project, board);
    await trackers.refresh(project);
    down = true;
    expect(await trackers.moveTo(project, "github", "12", "Done")).toBe("waiting");
    expect((await trackers.state(project)).moves.map(({ to }) => to)).toEqual(["Done"]);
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

  it("reads Linear's settings and the columns of statuses", () => {
    const defaults = parseSettings(null);
    expect(defaults.linear).toEqual({ on: false, team: null, agentsWrite: false });
    expect(defaults.statusColumns).toEqual({});
    expect(parseSettings({ linear: { on: true, team: "eng", agentsWrite: 1 } }).linear).toEqual({
      on: true,
      team: null,
      agentsWrite: false,
    });
    // As a saved file has it: `__proto__` is then a key like any other.
    const settings = parseSettings(
      JSON.parse(
        '{"columns": ["Todo", "Done"], "statusColumns": {"linear:ENG": {"Started": "Doing", "Finished": "Done"},' +
          ' "__proto__": {"x": "Done"}}}',
      ),
    );
    // A column since removed leaves its statuses Unmapped.
    expect(settings.statusColumns["linear:ENG"]).toEqual({ Finished: "Done" });
    expect(Object.getPrototypeOf(settings.statusColumns)).toBe(Object.prototype);
    expect(Object.hasOwn(settings.statusColumns, "__proto__")).toBe(true);
    settings.linear.team = "ENG";
    expect(columnOf(settings, "linear", "Finished")).toBe("Done");
    expect(columnOf(settings, "linear", "constructor")).toBeNull();
    expect(columnOf(settings, "local", "Todo")).toBe("Todo");
    expect(columnOf(settings, "github", "Open")).toBeNull();
    expect(placeByName(["todo", "Review"], ["Todo", "Done"])).toEqual({ todo: "Todo" });
  });

  it("lists a GitHub issue that isn't linked as it is", () => {
    const github12 = { ...issue("12"), source: "github" as const, pending: false };
    expect(mergeLinked([github12])).toEqual([github12]);
  });

  it("tells a key's tracker", () => {
    expect(parseKey("#12")).toEqual({ source: "github", key: "12" });
    expect(parseKey("t-3")).toEqual({ source: "local", key: "T-3" });
    expect(parseKey("frontend#12")).toEqual({ source: "github", key: "12", repo: "frontend" });
    expect(parseKey(" my app #12")).toEqual({ source: "github", key: "12", repo: "my app" });
    expect(parseKey("ENG-3")).toBeNull();
    expect(parseKey("eng-3", "ENG")).toEqual({ source: "linear", key: "ENG-3" });
    expect(parseKey("OPS-3", "ENG")).toBeNull();
    expect(parseKey("T-3", "T")).toEqual({ source: "local", key: "T-3" });
  });

  it("keeps the Linear key without ever giving it back", async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
    const ipc = { handle: (name: string, work: never) => void handlers.set(name, work) };
    let kept: string | null = null;
    let changes = 0;
    serveLinearKey(ipc, {
      has: async () => kept !== null,
      async save(key) {
        if (typeof key !== "string" || key === "") throw new Error("That doesn't look like a Linear API key.");
        kept = key;
      },
      async clear() {
        kept = null;
      },
    }, async () => {
      changes += 1;
    });
    const call = (name: string, ...args: unknown[]) => handlers.get(`issues:${name}`)!({}, ...args);
    expect([...handlers.keys()]).toEqual(["issues:hasLinearKey", "issues:saveLinearKey", "issues:forgetLinearKey"]);
    expect(await call("saveLinearKey", "")).toEqual({ ok: false, error: "That doesn't look like a Linear API key." });
    expect(await call("saveLinearKey", "lin_api_placeholder")).toEqual({ ok: true, data: null });
    expect(await call("hasLinearKey")).toEqual({ ok: true, data: true });
    expect(await call("forgetLinearKey")).toEqual({ ok: true, data: null });
    expect(await call("hasLinearKey")).toEqual({ ok: true, data: false });
    // The refused save changed nothing.
    expect(changes).toBe(2);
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
    expect(await call("setStatus", "local", "T-1", "Done", 3)).toEqual({
      ok: false,
      error: "needs a repository's name",
    });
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
