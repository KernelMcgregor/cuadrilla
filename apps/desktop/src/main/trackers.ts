// The trackers of each project (ADR 0015): its repo's GitHub issues when `origin` is on GitHub,
// and cuadrilla's own issues in `.agents/issues/`, each kept in step by an IssueSync. Which are
// on, where GitHub's status comes from and what agents may write are the user's choices, saved
// per repo under the service's home. Not in the repo: an agent can edit that, and a clone comes
// with whatever its authors wrote.

import {
  type Comment,
  DEFAULT_COLUMNS,
  ForgeAuthError,
  GitHubIssueTracker,
  type GitHubTrackerOptions,
  type IssueTracker,
  LocalIssueTracker,
  type NewTrackedIssue,
  type ProjectField,
  type RepoRef,
  tokenFromCli,
  type TrackedIssue,
  type TrackerKind,
} from "@openfleet/forge";

import { originOf } from "./forge";
import type { GitRunner } from "./git";
import {
  type ChangeOutcome,
  IssueSync,
  messageOf,
  type PendingStatus,
  type SourceState,
  type SyncDeps,
  type SyncedIssue,
} from "./issueSync";
import { LayoutStore } from "./layouts";
import type { TaskAgent } from "./task";

export interface TrackerSettings {
  github: {
    on: boolean;
    /** Leads may change its issues' status. Off until the user allows it: others see it. */
    agentsWrite: boolean;
    /** The Project field an issue's status is; null: open or closed. */
    status: { projectId: string; fieldId: string } | null;
  };
  /** Always on, so there is a place for issues without any host. */
  local: { agentsWrite: boolean };
  /** The board's columns: a local issue's statuses. */
  columns: string[];
}

/** A chat that works on an issue. The URL is kept so that the link outlives its tracker. */
export interface IssueLink {
  source: TrackerKind;
  key: string;
  url: string | null;
  /** The chat's lead. */
  chat: string;
}

export interface TrackersState {
  sources: (SourceState & { agentsWrite: boolean })[];
  issues: SyncedIssue[];
  links: IssueLink[];
  /** Why GitHub's issues aren't there though they are on; null when they are, or can't be. */
  problem: string | null;
}

export interface TrackerDeps extends Pick<SyncDeps, "now" | "later"> {
  run: GitRunner;
  github(repo: RepoRef, status: TrackerSettings["github"]["status"]): Promise<GitHubSource>;
  /** The project's issues or their state changed. */
  changed(path: string): void;
}

export type GitHubSource = IssueTracker & Pick<GitHubIssueTracker, "projectFields">;

/** Many links fit: about 150 bytes each. */
const LINKS_BYTES = 4 * 1024 * 1024;
const COLUMNS = 30;

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const record = (value: unknown) =>
  (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;

/** The settings a saved or received value holds; what is missing or wrong is the default. */
export function parseSettings(value: unknown): TrackerSettings {
  const { github, local, columns } = record(value);
  const { on, agentsWrite, status } = record(github);
  const { projectId, fieldId } = record(status);
  const names = Array.isArray(columns)
    ? [...new Set(columns.filter(isText).map((name) => name.trim()))].filter(isText)
    : [];
  return {
    github: {
      on: on !== false,
      agentsWrite: agentsWrite === true,
      status: isText(projectId) && isText(fieldId) ? { projectId, fieldId } : null,
    },
    local: { agentsWrite: record(local).agentsWrite !== false },
    columns: names.length > 0 ? names.slice(0, COLUMNS) : DEFAULT_COLUMNS,
  };
}

function parseLinks(value: unknown): IssueLink[] {
  if (!Array.isArray(value)) return [];
  return value.map(record).flatMap(({ source, key, url, chat }) =>
    (source === "github" || source === "local") && isText(key) && isText(chat)
      ? [{ source, key, url: isText(url) ? url : null, chat }]
      : [],
  );
}

function parsePending(value: unknown): PendingStatus[] {
  if (!Array.isArray(value)) return [];
  return value.map(record).flatMap(({ key, status, from }) =>
    isText(key) && isText(status)
      ? [{ key, status, waited: true, ...((isText(from) || from === null) && { from }) }]
      : [],
  );
}

/** The tracker an issue is in, by how its key is written, and the key as the tracker has it. */
export function parseKey(text: string): { source: TrackerKind; key: string } | null {
  const number = /^#?([1-9]\d{0,8})$/.exec(text.trim());
  if (number) return { source: "github", key: number[1] };
  const local = /^T-[1-9]\d{0,8}$/i.exec(text.trim());
  return local ? { source: "local", key: local[0].toUpperCase() } : null;
}

const labelOf = ({ source, key }: { source: TrackerKind; key: string }) =>
  source === "github" ? `#${key}` : key;

const NAMES: Record<TrackerKind, string> = { github: "GitHub", local: "this project's own issues" };

/** The agent and those above it in the live state: its chat's lead is the last. */
export function chatOf(state: unknown, agentId: string): string[] {
  const projects = record(state).projects;
  for (const project of Array.isArray(projects) ? projects : []) {
    const { agents } = record(project);
    const listed = (Array.isArray(agents) ? agents : []) as TaskAgent[];
    const byId = new Map(listed.map((agent) => [agent?.id, agent]));
    const chain: string[] = [];
    let current = byId.get(agentId);
    while (current && !chain.includes(current.id)) {
      chain.push(current.id);
      current = isText(current.parent_id) ? byId.get(current.parent_id) : undefined;
    }
    if (chain.length > 0) return chain;
  }
  return [];
}

interface Project {
  settings: TrackerSettings;
  syncs: Map<TrackerKind, IssueSync>;
  github: GitHubSource | null;
  problem: string | null;
}

export class Trackers {
  private readonly settings: LayoutStore;
  private readonly links: LayoutStore;
  private readonly pending: LayoutStore;
  private readonly projects = new Map<string, Promise<Project>>();
  /** The same, once built. */
  private readonly current = new Map<string, Project>();
  /** The projects whose window is open: only these are read again and again. */
  private readonly open = new Set<string>();
  private linking: Promise<unknown> = Promise.resolve();

  constructor(
    home: string,
    private readonly deps: TrackerDeps,
  ) {
    this.settings = new LayoutStore(home, "issue-trackers");
    this.links = new LayoutStore(home, "issue-links", LINKS_BYTES);
    this.pending = new LayoutStore(home, "issue-changes");
  }

  /** The project's window opened: its trackers are read from now on. */
  async watch(path: string): Promise<void> {
    this.open.add(path);
    const { syncs } = await this.project(path);
    if (this.open.has(path)) for (const sync of syncs.values()) sync.start();
  }

  /** Its window closed. */
  async unwatch(path: string): Promise<void> {
    this.open.delete(path);
    const { syncs } = await this.project(path);
    if (!this.open.has(path)) for (const sync of syncs.values()) sync.stop();
  }

  async state(path: string): Promise<TrackersState> {
    const { settings, syncs, problem } = await this.project(path);
    const all = [...syncs.values()];
    return {
      sources: all.map((sync) => {
        const state = sync.state();
        return { ...state, agentsWrite: settings[state.source].agentsWrite };
      }),
      issues: all.flatMap((sync) => sync.list()),
      links: parseLinks(await this.links.load(path)),
      problem,
    };
  }

  async refresh(path: string): Promise<void> {
    const project = await this.project(path);
    // A sign-in or an `origin` remote made since is found.
    if (project.settings.github.on && project.github === null) await this.rebuild(path);
    const { syncs } = await this.project(path);
    await Promise.all([...syncs.values()].map((sync) => sync.refresh()));
  }

  async loadSettings(path: string): Promise<TrackerSettings> {
    return parseSettings(await this.settings.load(path));
  }

  async saveSettings(path: string, value: unknown): Promise<void> {
    await this.settings.save(path, parseSettings(value));
    await this.rebuild(path);
  }

  /** The Project fields GitHub's status can come from. */
  async projectFields(path: string): Promise<ProjectField[]> {
    const { github, problem } = await this.project(path);
    if (github === null) throw new Error(problem ?? "GitHub's issues are off, or not this project's.");
    return github.projectFields();
  }

  async setStatus(
    path: string,
    source: TrackerKind,
    key: string,
    status: string,
  ): Promise<ChangeOutcome> {
    return (await this.sync(path, source)).setStatus(key, status);
  }

  async create(path: string, source: TrackerKind, issue: NewTrackedIssue): Promise<TrackedIssue> {
    return (await this.sync(path, source)).create(issue);
  }

  async get(path: string, source: TrackerKind, key: string): Promise<TrackedIssue> {
    return (await this.sync(path, source)).tracker.get(key);
  }

  async comments(path: string, source: TrackerKind, key: string): Promise<Comment[]> {
    return (await this.sync(path, source)).tracker.comments(key);
  }

  async comment(path: string, source: TrackerKind, key: string, body: string): Promise<Comment> {
    return (await this.sync(path, source)).tracker.comment(key, body);
  }

  async subIssues(path: string, source: TrackerKind, key: string): Promise<TrackedIssue[]> {
    return (await this.sync(path, source)).tracker.subIssues(key);
  }

  /** The chat works on the issue. */
  link(path: string, link: IssueLink): Promise<void> {
    const change = async () => {
      const links = parseLinks(await this.links.load(path));
      const same = (each: IssueLink) =>
        each.source === link.source && each.key === link.key && each.chat === link.chat;
      await this.links.save(path, [...links.filter((each) => !same(each)), link]);
      this.deps.changed(path);
    };
    const linked = this.linking.then(change);
    this.linking = linked.catch(() => {});
    return linked;
  }

  /** The chat works on an issue of the repo's host; nothing to keep when that isn't GitHub. */
  async linkHostIssue(path: string, key: string, chat: string): Promise<void> {
    const { syncs } = await this.project(path);
    const sync = syncs.get("github");
    if (!sync) return;
    const url = sync.list().find((issue) => issue.key === key)?.url ?? null;
    await this.link(path, { source: "github", key, url, chat });
  }

  /** A lead sets the status of the issue it names, or of the one its chat works on. `chat`: the
   *  agent and those above it. */
  async setByAgent(
    path: string,
    chat: string[],
    issue: string | null,
    status: string,
  ): Promise<{ issue: string; status: string; note?: string }> {
    const { source, key } = issue === null ? await this.linked(path, chat) : named(issue);
    const { settings } = await this.project(path);
    const sync = await this.sync(path, source);
    if (!settings[source].agentsWrite) {
      throw new Error(
        `the owner hasn't allowed agents to change statuses in ${NAMES[source]}; leave it to them`,
      );
    }
    const outcome = await sync.setStatus(key, status);
    const label = labelOf({ source, key });
    if (outcome === "waiting") {
      const note = `${NAMES[source]} can't be reached now; the change goes out when it can`;
      return { issue: label, status, note };
    }
    const now = sync.list().find((each) => each.key === key)?.status ?? status;
    return outcome === "overtaken"
      ? { issue: label, status: now, note: "someone changed it there meanwhile; that stands" }
      : { issue: label, status: now };
  }

  private async linked(path: string, chat: string[]) {
    const links = parseLinks(await this.links.load(path)).filter((link) => chat.includes(link.chat));
    if (links.length === 1) return links[0];
    throw new Error(
      links.length === 0
        ? "no issue is linked to this chat; name one: 12 or #12 on GitHub, T-12 for a local issue"
        : `this chat works on ${links.map(labelOf).join(", ")}; name one`,
    );
  }

  private async sync(path: string, source: TrackerKind): Promise<IssueSync> {
    const { syncs, problem } = await this.project(path);
    const sync = syncs.get(source);
    if (!sync) throw new Error(problem ?? `${NAMES[source]} isn't a source of this project's issues`);
    return sync;
  }

  // -- the trackers of a project ----------------------------------------------------------------

  private project(path: string): Promise<Project> {
    return this.projects.get(path) ?? this.start(path);
  }

  private start(path: string, waiting: Record<string, PendingStatus[]> = {}): Promise<Project> {
    const project = this.build(path, waiting);
    this.projects.set(path, project);
    project.then(
      (built) => this.current.set(path, built),
      () => this.projects.delete(path),
    );
    return project;
  }

  /** With the settings as they are now. */
  private async rebuild(path: string): Promise<void> {
    const before = await this.projects.get(path);
    // What waits goes along: its last save may still be on its way to the disk.
    const waiting: Record<string, PendingStatus[]> = {};
    for (const [kind, sync] of before?.syncs ?? []) {
      sync.stop();
      waiting[kind] = sync.waiting();
    }
    this.start(path, waiting);
    if (this.open.has(path)) await this.watch(path);
    this.deps.changed(path);
  }

  private async build(path: string, carried: Record<string, PendingStatus[]>): Promise<Project> {
    const settings = await this.loadSettings(path);
    const waiting = { ...record(await this.pending.load(path)), ...carried };
    const project: Project = { settings, syncs: new Map(), github: null, problem: null };
    const kept: Record<string, unknown> = { ...waiting };
    const add = (tracker: IssueTracker) => {
      const { kind } = tracker;
      const deps: SyncDeps = {
        now: this.deps.now,
        later: this.deps.later,
        changed: () => this.deps.changed(path),
        keep: (pending) => {
          // One that was replaced, ending its last request: the new one holds the changes.
          if (this.current.get(path) !== project) return;
          kept[kind] = pending;
          this.pending.save(path, kept).catch(() => {}); // it still waits here, until the app quits
        },
      };
      project.syncs.set(kind, new IssueSync(tracker, deps, parsePending(waiting[kind])));
    };
    if (settings.github.on) {
      const remote = await originOf(this.deps.run, path, "issues");
      // No remote, or another host: the project has no GitHub issues, which is no problem.
      if (typeof remote !== "string" && remote.kind === "github") {
        try {
          project.github = await this.deps.github(remote.repo, settings.github.status);
          add(project.github);
        } catch (error) {
          project.problem = error instanceof ForgeAuthError ? error.message : messageOf(error);
        }
      }
    }
    add(new LocalIssueTracker({ project: path, columns: settings.columns, now: this.deps.now }));
    return project;
  }
}

function named(issue: string): { source: TrackerKind; key: string } {
  const found = parseKey(issue);
  if (found === null) {
    throw new Error(`${issue} isn't an issue's key: 12 or #12 on GitHub, T-12 for a local issue`);
  }
  return found;
}

/** GitHub signed in with the user's `gh` token. */
export async function cliGitHub(
  repo: RepoRef,
  status: TrackerSettings["github"]["status"],
  options: Pick<GitHubTrackerOptions, "fetch"> & { token?: string } = {},
): Promise<GitHubSource> {
  const token = options.token ?? (await tokenFromCli("github"));
  return new GitHubIssueTracker({
    repo,
    token,
    ...(options.fetch && { fetch: options.fetch }),
    ...(status && { status }),
  });
}
