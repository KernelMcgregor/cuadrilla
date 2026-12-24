// The trackers of each project (ADR 0015): the GitHub issues of each of its repositories whose
// `origin` is on GitHub (ADR 0019), a Linear team's, and cuadrilla's own issues in `.agents/issues/`, each kept in step by an
// IssueSync. Which are on, where GitHub's status comes from, which Linear team, the column each
// source's statuses go in and what agents may write are the user's choices, saved per repo under
// the service's home. Not in the repo: an agent can edit that, and a clone comes with whatever
// its authors wrote.

import {
  type Comment,
  DEFAULT_COLUMNS,
  ForgeAuthError,
  GitHubIssueTracker,
  type GitHubTrackerOptions,
  type IssueTracker,
  LinearIssueTracker,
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
import { isTeamKey, issueLabel, sourceId } from "./issueRules";
import {
  type ChangeOutcome,
  IssueSync,
  messageOf,
  POLL_MS,
  type PendingStatus,
  type SourceState,
  type SyncDeps,
  type SyncedIssue,
} from "./issueSync";
import { LayoutStore } from "./layouts";
import { findRepos } from "./repos";
import type { TaskAgent } from "./task";

export interface TrackerSettings {
  github: {
    on: boolean;
    /** Leads may change its issues' status. Off until the user allows it: others see it. */
    agentsWrite: boolean;
    /** The Project field an issue's status is; null: open or closed, as it is in a folder with
     *  several GitHub repositories. */
    status: { projectId: string; fieldId: string } | null;
  };
  /** Off until the user picks a team; its key is in the keychain, not here. */
  linear: { on: boolean; team: string | null; agentsWrite: boolean };
  /** Always on, so there is a place for issues without any host. */
  local: { agentsWrite: boolean };
  /** The board's columns: a local issue's statuses. */
  columns: string[];
  /** The column of each status, by scope (`scopeOf`): Linear's are per team. A status that
   *  isn't here is Unmapped. A local issue's statuses are the columns themselves. */
  statusColumns: Record<string, Record<string, string>>;
}

/** An issue of a folder: `frontend` #12 and `backend` #12 are two. `repo`: its repository's
 *  directory, in a folder that holds repositories (ADR 0019). */
export interface IssueId {
  source: TrackerKind;
  key: string;
  repo?: string;
}

/** A chat that works on an issue. The URL is kept so that the link outlives its tracker. */
export interface IssueLink extends IssueId {
  url: string | null;
  /** The chat's lead. */
  chat: string;
}

/** Another tracker's issue that is the same issue. */
export interface IssueRef extends IssueId {
  url: string | null;
}

/** An issue as the app lists it: one linked in both GitHub and Linear is listed once, as the
 *  Linear issue, with the GitHub one in `also`. */
export interface ListedIssue extends SyncedIssue {
  also?: IssueRef[];
  /** The board's column its status is in; null or absent: Unmapped. */
  column?: string | null;
}

/** A card moved here, by an agent or by you, for the board's Live list. */
export interface IssueMove extends IssueId {
  title: string;
  /** The columns it left and went to; null: Unmapped. */
  from: string | null;
  to: string | null;
  status: string;
  by: "agent" | "you";
  /** The agent that moved it, when it is known. */
  agent: string | null;
  /** In milliseconds since the epoch. */
  at: number;
}

export interface TrackersState {
  sources: (SourceState & {
    agentsWrite: boolean;
    /** Where its statuses' columns are kept in the settings. */
    scope: string;
    /** Its statuses that have no column yet. */
    unmapped: string[];
  })[];
  issues: ListedIssue[];
  links: IssueLink[];
  /** Why a source that is on isn't there; null when every one is, or can't be. */
  problem: string | null;
  /** The board's columns, in their order. */
  columns: string[];
  /** The last cards moved here since the app started, the newest first. */
  moves: IssueMove[];
}

export interface TrackerDeps extends Pick<SyncDeps, "now" | "later"> {
  run: GitRunner;
  github(repo: RepoRef, status: TrackerSettings["github"]["status"]): Promise<GitHubSource>;
  /** The team's tracker; throws `ForgeAuthError` when there is no key. */
  linear(team: string): Promise<IssueTracker>;
  /** The project's issues or their state changed. */
  changed(path: string): void;
}

export type GitHubSource = IssueTracker & Pick<GitHubIssueTracker, "projectFields">;

/** Many links fit: about 150 bytes each. */
const LINKS_BYTES = 4 * 1024 * 1024;
const COLUMNS = 30;
/** Teams come and go: the maps of a few dozen are kept. */
const SCOPES = 50;
const STATUSES = 200;
/** The Live list's length. */
const MOVES = 30;

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const record = (value: unknown) =>
  (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;

/** The settings a saved or received value holds; what is missing or wrong is the default. */
export function parseSettings(value: unknown): TrackerSettings {
  const { github, linear, local, columns, statusColumns } = record(value);
  const { on, agentsWrite, status } = record(github);
  const { projectId, fieldId } = record(status);
  const team = record(linear);
  const names = Array.isArray(columns)
    ? [...new Set(columns.filter(isText).map((name) => name.trim()))].filter(isText)
    : [];
  const kept = names.length > 0 ? names.slice(0, COLUMNS) : DEFAULT_COLUMNS;
  return {
    github: {
      on: on !== false,
      agentsWrite: agentsWrite === true,
      status: isText(projectId) && isText(fieldId) ? { projectId, fieldId } : null,
    },
    linear: {
      on: team.on === true,
      team: isTeamKey(team.team) ? team.team : null,
      agentsWrite: team.agentsWrite === true,
    },
    local: { agentsWrite: record(local).agentsWrite !== false },
    columns: kept,
    statusColumns: parseStatusColumns(statusColumns, kept),
  };
}

/** Only columns that are still there: a status placed in a column since removed is Unmapped. */
function parseStatusColumns(value: unknown, columns: string[]): TrackerSettings["statusColumns"] {
  // Built with fromEntries, so that a scope or status named `__proto__` is only a name.
  return Object.fromEntries(
    Object.entries(record(value))
      .slice(0, SCOPES)
      .map(([scope, map]) => [
        scope,
        Object.fromEntries(
          Object.entries(record(map))
            .filter((entry): entry is [string, string] => columns.includes(entry[1] as string))
            .slice(0, STATUSES),
        ),
      ]),
  );
}

/** Where a source's map of statuses to columns is kept: a Linear team's states are its own. */
export function scopeOf(source: TrackerKind, settings: TrackerSettings): string {
  return source === "linear" ? `linear:${settings.linear.team ?? ""}` : source;
}

/** The column a status of the source goes in; null: Unmapped. */
export function columnOf(
  settings: TrackerSettings,
  source: TrackerKind,
  status: string | null,
): string | null {
  if (status === null) return null;
  if (source === "local") return settings.columns.includes(status) ? status : null;
  const map = settings.statusColumns[scopeOf(source, settings)] ?? {};
  return Object.hasOwn(map, status) ? map[status] : null;
}

/** The status that puts an issue of the source in the column: a local issue's is the column;
 *  another source's, the first of its `statuses` placed there. Null when none is. */
export function statusFor(
  settings: TrackerSettings,
  source: TrackerKind,
  column: string,
  statuses: string[],
): string | null {
  if (!settings.columns.includes(column)) return null;
  if (source === "local") return column;
  return statuses.find((status) => columnOf(settings, source, status) === column) ?? null;
}

/** The columns a source's statuses go in when they are first seen: the column of the same
 *  name, whatever its case. The others are Unmapped until the user places them. */
export function placeByName(statuses: string[], columns: string[]): Record<string, string> {
  const byName = new Map(columns.map((column) => [column.trim().toLowerCase(), column]));
  return Object.fromEntries(
    statuses.flatMap((status) => {
      const column = byName.get(status.trim().toLowerCase());
      return column === undefined ? [] : [[status, column]];
    }),
  );
}

/** One entry for an issue linked in both GitHub and Linear (Linear's GitHub link): the Linear
 *  issue, which names the GitHub one in `also`. */
export function mergeLinked(issues: SyncedIssue[]): ListedIssue[] {
  const listed: ListedIssue[] = issues.map((issue) => ({ ...issue }));
  const twins = new Map<string, ListedIssue>();
  for (const issue of listed) {
    if (issue.source !== "linear") continue;
    for (const url of issue.links ?? []) {
      if (!twins.has(url.toLowerCase())) twins.set(url.toLowerCase(), issue);
    }
  }
  return listed.filter((issue) => {
    const twin =
      issue.source === "github" && issue.url ? twins.get(issue.url.toLowerCase()) : undefined;
    if (twin === undefined) return true;
    twin.also = [...(twin.also ?? []), { ...idOf(issue), url: issue.url }];
    return false;
  });
}

/** Only what identifies the issue; no `repo` where there is none. */
function idOf({ source, key, repo }: IssueId): IssueId {
  return { source, key, ...(repo !== undefined && { repo }) };
}

const sameIssue = (a: IssueId, b: IssueId) =>
  a.source === b.source && a.key === b.key && a.repo === b.repo;

const SOURCES: TrackerKind[] = ["github", "linear", "local"];

function parseLinks(value: unknown): IssueLink[] {
  if (!Array.isArray(value)) return [];
  return value.map(record).flatMap(({ source, key, repo, url, chat }) => {
    if (!SOURCES.includes(source as TrackerKind) || !isText(key) || !isText(chat)) return [];
    const id = idOf({ source: source as TrackerKind, key, ...(isText(repo) && { repo }) });
    return [{ ...id, url: isText(url) ? url : null, chat }];
  });
}

function parsePending(value: unknown): PendingStatus[] {
  if (!Array.isArray(value)) return [];
  return value.map(record).flatMap(({ key, status, from }) =>
    isText(key) && isText(status)
      ? [{ key, status, waited: true, ...((isText(from) || from === null) && { from }) }]
      : [],
  );
}

/** The tracker an issue is in, by how its key is written, and the key as the tracker has it.
 *  `frontend#12`, or `frontend #12` as the app shows it, names a repository of the folder.
 *  `team`: the Linear team's key. A local `T-3` wins over a team whose key is `T`. */
export function parseKey(
  text: string,
  team: string | null = null,
): IssueId | null {
  const number = /^#?([1-9]\d{0,8})$/.exec(text.trim());
  if (number) return { source: "github", key: number[1] };
  const inRepo = /^(.*\S)\s*#([1-9]\d{0,8})$/.exec(text.trim());
  if (inRepo) return { source: "github", key: inRepo[2], repo: inRepo[1] };
  const local = /^T-[1-9]\d{0,8}$/i.exec(text.trim());
  if (local) return { source: "local", key: local[0].toUpperCase() };
  const linear = /^([A-Z][A-Z0-9]{0,9})-[1-9]\d{0,8}$/i.exec(text.trim());
  return linear && team !== null && linear[1].toUpperCase() === team
    ? { source: "linear", key: linear[0].toUpperCase() }
    : null;
}

const labelOf = ({ key, repo }: IssueId) => issueLabel(key, repo);

const NAMES: Record<TrackerKind, string> = {
  github: "GitHub",
  linear: "Linear",
  local: "this project's own issues",
};

const KEYS_HINT = "12 or #12 on GitHub (frontend#12 in a folder of several repositories), ENG-12 on Linear, T-12 for a local issue";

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
  /** By `sourceId`. */
  syncs: Map<string, IssueSync>;
  /** The only GitHub repository, whose Project fields can be read; null with none or several. */
  github: GitHubSource | null;
  /** Why a source that is on isn't there, by `sourceId`. */
  problems: Map<string, string>;
}

/** One of a folder's repositories on GitHub; `name` as `IssueId.repo`. */
interface GitHubRepo {
  name?: string;
  repo: RepoRef;
}

const gitHubSyncs = (project: Project) =>
  [...project.syncs.values()].filter((sync) => sync.tracker.kind === "github");

export class Trackers {
  private readonly settings: LayoutStore;
  private readonly links: LayoutStore;
  private readonly pending: LayoutStore;
  private readonly projects = new Map<string, Promise<Project>>();
  /** The same, once built. */
  private readonly current = new Map<string, Project>();
  /** The projects whose window is open: only these are read again and again. */
  private readonly open = new Set<string>();
  /** How to call off the next look for repositories cloned into an open folder. */
  private readonly looks = new Map<string, () => void>();
  /** Each project's Live list: kept while the app runs, not on disk. */
  private readonly moves = new Map<string, IssueMove[]>();
  private linking: Promise<unknown> = Promise.resolve();
  /** The settings are written one change at a time: the user's, or statuses placed when first
   *  seen. */
  private saving: Promise<unknown> = Promise.resolve();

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
    if (!this.open.has(path)) return;
    for (const sync of syncs.values()) sync.start();
    this.lookLater(path);
  }

  /** Its window closed. */
  async unwatch(path: string): Promise<void> {
    this.open.delete(path);
    this.looks.get(path)?.();
    this.looks.delete(path);
    const { syncs } = await this.project(path);
    if (!this.open.has(path)) for (const sync of syncs.values()) sync.stop();
  }

  async state(path: string): Promise<TrackersState> {
    const { settings, syncs, problems } = await this.project(path);
    const all = [...syncs.values()];
    return {
      sources: all.map((sync) => {
        const state = sync.state();
        // A status the tracker no longer has, but an issue still does, is Unmapped too.
        const statuses = new Set([
          ...state.statuses,
          ...sync.list().flatMap((each) => each.status ?? []),
        ]);
        return {
          ...state,
          agentsWrite: settings[state.source].agentsWrite,
          scope: scopeOf(state.source, settings),
          unmapped: [...statuses].filter(
            (status) => columnOf(settings, state.source, status) === null,
          ),
        };
      }),
      issues: mergeLinked(all.flatMap((sync) => sync.list())).map((issue) => ({
        ...issue,
        column: columnOf(settings, issue.source, issue.status),
      })),
      links: parseLinks(await this.links.load(path)),
      // Said once, when every repository's is the same: no sign-in.
      problem: [...new Set(problems.values())].join(" ") || null,
      columns: settings.columns,
      moves: this.moves.get(path) ?? [],
    };
  }

  async refresh(path: string): Promise<void> {
    const { settings, syncs: before, problems } = await this.project(path);
    // A sign-in, a Linear key, an `origin` remote or a repository made since is found.
    const missing = problems.size > 0 || (settings.linear.on && !before.has("linear"));
    if (missing || (await this.reposChanged(path))) await this.rebuild(path);
    const { syncs } = await this.project(path);
    await Promise.all([...syncs.values()].map((sync) => sync.refresh()));
  }

  /** The Linear key was saved or forgotten: every project with Linear on signs in again. */
  async linearKeyChanged(): Promise<void> {
    const using = [...this.current].filter(([, project]) => project.settings.linear.on);
    await Promise.all(using.map(([path]) => this.rebuild(path)));
  }

  /** A new GitHub sign-in (forgeSignIn.ts): every project with GitHub on takes the new token,
   *  also one whose old token GitHub stopped accepting. */
  async githubSignedIn(): Promise<void> {
    const using = [...this.current].filter(([, project]) => project.settings.github.on);
    await Promise.all(using.map(([path]) => this.rebuild(path)));
  }

  async loadSettings(path: string): Promise<TrackerSettings> {
    return parseSettings(await this.settings.load(path));
  }

  /** `renamed`: columns renamed, by their old and new names. A local issue's status is its
   *  column, so the local issues in each go along. */
  async saveSettings(
    path: string,
    value: unknown,
    renamed: [was: string, now: string][] = [],
  ): Promise<void> {
    const settings = parseSettings(value);
    await this.inOrder(() => this.settings.save(path, settings));
    await this.rebuild(path);
    const moves = new Map(renamed.filter(([, now]) => settings.columns.includes(now)));
    if (moves.size === 0) return;
    const local = await this.sync(path, "local");
    await local.refresh(); // rebuilt: it may not have read its files yet
    for (const issue of local.list()) {
      const now = issue.status === null ? undefined : moves.get(issue.status);
      if (now !== undefined) await local.setStatus(issue.key, now);
    }
  }

  /** The Project fields GitHub's status can come from. */
  async projectFields(path: string): Promise<ProjectField[]> {
    const project = await this.project(path);
    const { github, problems } = project;
    if (github === null) {
      throw new Error(
        gitHubSyncs(project).length > 1
          ? "This folder has several GitHub repositories: their issues are open or closed."
          : ([...problems].find(([id]) => id.startsWith("github"))?.[1] ??
            "GitHub's issues are off, or not this project's."),
      );
    }
    return github.projectFields();
  }

  async setStatus(
    path: string,
    source: TrackerKind,
    key: string,
    status: string,
    repo?: string,
  ): Promise<ChangeOutcome> {
    return this.change(path, { source, key, repo }, status, { by: "you", agent: null });
  }

  /** You moved the card to the column: its issue takes the status placed there. */
  async moveTo(
    path: string,
    source: TrackerKind,
    key: string,
    column: string,
    repo?: string,
  ): Promise<ChangeOutcome> {
    const { settings } = await this.project(path);
    if (!settings.columns.includes(column)) throw new Error(`There's no column ${column}.`);
    const sync = await this.sync(path, source, repo);
    const current = sync.list().find((each) => each.key === key)?.status ?? null;
    if (columnOf(settings, source, current) === column) return "saved";
    const status = statusFor(settings, source, column, sync.state().statuses);
    if (status === null) {
      throw new Error(
        `No status of ${NAMES[source]} is in ${column}: place one there in Columns and statuses.`,
      );
    }
    return this.setStatus(path, source, key, status, repo);
  }

  async create(
    path: string,
    source: TrackerKind,
    issue: NewTrackedIssue,
    repo?: string,
  ): Promise<TrackedIssue> {
    return (await this.sync(path, source, repo)).create(issue);
  }

  async get(
    path: string,
    source: TrackerKind,
    key: string,
    repo?: string,
  ): Promise<TrackedIssue> {
    return (await this.sync(path, source, repo)).tracker.get(key);
  }

  async comments(
    path: string,
    source: TrackerKind,
    key: string,
    repo?: string,
  ): Promise<Comment[]> {
    return (await this.sync(path, source, repo)).tracker.comments(key);
  }

  async comment(
    path: string,
    source: TrackerKind,
    key: string,
    body: string,
    repo?: string,
  ): Promise<Comment> {
    return (await this.sync(path, source, repo)).tracker.comment(key, body);
  }

  async subIssues(
    path: string,
    source: TrackerKind,
    key: string,
    repo?: string,
  ): Promise<TrackedIssue[]> {
    return (await this.sync(path, source, repo)).tracker.subIssues(key);
  }

  /** The chat works on the issue. */
  link(path: string, link: IssueLink): Promise<void> {
    const change = async () => {
      const links = parseLinks(await this.links.load(path));
      const same = (each: IssueLink) => sameIssue(each, link) && each.chat === link.chat;
      await this.links.save(path, [...links.filter((each) => !same(each)), link]);
      this.deps.changed(path);
    };
    const linked = this.linking.then(change);
    this.linking = linked.catch(() => {});
    return linked;
  }

  /** A lead sets the status of the issue it names, or of the one its chat works on. `chat`: the
   *  agent and those above it. */
  async setByAgent(
    path: string,
    chat: string[],
    issue: string | null,
    status: string,
  ): Promise<{ issue: string; status: string; note?: string }> {
    const { settings } = await this.project(path);
    const id =
      issue === null
        ? await this.linked(path, chat)
        : await this.inOneRepo(path, chat, named(issue, settings.linear.team));
    const { source, key } = id;
    const sync = await this.sync(path, source, id.repo);
    if (!settings[source].agentsWrite) {
      throw new Error(
        `the owner hasn't allowed agents to change statuses in ${NAMES[source]}; leave it to them`,
      );
    }
    const outcome = await this.change(path, id, status, {
      by: "agent",
      agent: chat[0] ?? null,
    });
    const label = labelOf(id);
    if (outcome === "waiting") {
      const note = `${NAMES[source]} can't be reached now; the change goes out when it can`;
      return { issue: label, status, note };
    }
    const now = sync.list().find((each) => each.key === key)?.status ?? status;
    return outcome === "overtaken"
      ? { issue: label, status: now, note: "someone changed it there meanwhile; that stands" }
      : { issue: label, status: now };
  }

  /** Sets the status, and puts the move on the Live list unless the source's own change won. */
  private async change(
    path: string,
    id: IssueId,
    status: string,
    who: Pick<IssueMove, "by" | "agent">,
  ): Promise<ChangeOutcome> {
    const project = await this.project(path);
    const { source, key } = id;
    const sync = await this.sync(path, source, id.repo);
    const find = () => sync.list().find((each) => each.key === key);
    const before = find()?.status ?? null;
    const outcome = await sync.setStatus(key, status);
    const after = find();
    if (outcome === "overtaken" || after === undefined || after.status === before) return outcome;
    const { settings } = project;
    const move: IssueMove = {
      ...idOf({ source, key, repo: sync.repo }),
      title: after.title,
      from: columnOf(settings, source, before),
      to: columnOf(settings, source, after.status),
      status: after.status ?? status,
      ...who,
      at: this.deps.now(),
    };
    this.moves.set(path, [move, ...(this.moves.get(path) ?? [])].slice(0, MOVES));
    this.deps.changed(path);
    return outcome;
  }

  private async linked(path: string, chat: string[]) {
    const links = parseLinks(await this.links.load(path)).filter((link) => chat.includes(link.chat));
    if (links.length === 1) return links[0];
    throw new Error(
      links.length === 0
        ? `no issue is linked to this chat; name one: ${KEYS_HINT}`
        : `this chat works on ${links.map(labelOf).join(", ")}; name one`,
    );
  }

  /** The issue an agent named, with its repository. A bare number in a folder with several is the
   *  one its chat works on, or else refused: the same number may be an issue in each. */
  private async inOneRepo(path: string, chat: string[], id: IssueId): Promise<IssueId> {
    const repos = gitHubSyncs(await this.project(path)).flatMap((sync) => sync.repo ?? []);
    if (id.source !== "github" || id.repo !== undefined || repos.length < 2) return id;
    const linked = parseLinks(await this.links.load(path)).filter(
      (link) => chat.includes(link.chat) && link.source === "github" && link.key === id.key,
    );
    const theirs = [...new Set(linked.flatMap((link) => link.repo ?? []))];
    if (theirs.length === 1) return { ...id, repo: theirs[0] };
    throw new Error(
      `#${id.key} may be an issue of ${repos.join(" or ")}; name its repository, as in ` +
        `${repos[0]}#${id.key}`,
    );
  }

  private async sync(path: string, source: TrackerKind, repo?: string): Promise<IssueSync> {
    const project = await this.project(path);
    const { syncs, problems } = project;
    const id = sourceId({ source, repo });
    const sync = syncs.get(id);
    if (sync) return sync;
    if (source === "github") {
      const all = gitHubSyncs(project);
      // Unnamed, it is the only one.
      if (repo === undefined && all.length === 1) return all[0];
      const names = all.flatMap((each) => each.repo ?? []).join(", ");
      if (names !== "" && !problems.has(id)) {
        throw new Error(
          repo === undefined
            ? `say which repository's: ${names}`
            : `${repo} isn't a repository of this folder with GitHub issues; it has ${names}`,
        );
      }
    }
    const why = problems.get(id) ?? [...problems].find(([each]) => each.startsWith(`${source}:`))?.[1];
    throw new Error(why ?? `${NAMES[source]} isn't a source of this project's issues`);
  }

  private inOrder<T>(work: () => Promise<T>): Promise<T> {
    const next = this.saving.then(work);
    this.saving = next.catch(() => {});
    return next;
  }

  /** Places a source's statuses the first time it is read with none placed for its scope. Later
   *  ones stay Unmapped until the user places them. */
  private seed(path: string, project: Project, sync: IssueSync): void {
    const { kind } = sync.tracker;
    if (kind === "local" || this.current.get(path) !== project) return;
    const scope = scopeOf(kind, project.settings);
    const statuses = sync.state().statuses;
    if (statuses.length === 0 || Object.hasOwn(project.settings.statusColumns, scope)) return;
    const placed = placeByName(statuses, project.settings.columns);
    project.settings.statusColumns = { ...project.settings.statusColumns, [scope]: placed };
    this.inOrder(async () => {
      // As saved now, which a change by the user since may have made.
      const saved = await this.loadSettings(path);
      if (Object.hasOwn(saved.statusColumns, scope) || scopeOf(kind, saved) !== scope) return;
      await this.settings.save(path, {
        ...saved,
        statusColumns: { ...saved.statusColumns, [scope]: placed },
      });
    }).catch(() => {}); // placed for this run: the next one places them again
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

  /** The folder's repositories on GitHub. One in the folder itself, or above it, has no name.
   *  Two of the same `origin`, such as a worktree beside its repository, are one source. */
  private async gitHubRepos(path: string): Promise<GitHubRepo[]> {
    const found = await findRepos(path);
    const places: { name?: string; path: string }[] =
      found.length === 0 || found[0].path === path ? [{ path }] : found;
    const remotes = await Promise.all(
      places.map(async (place) => ({
        place,
        remote: await originOf(this.deps.run, place.path, "issues"),
      })),
    );
    const repos = new Map<string, GitHubRepo>();
    for (const { place, remote } of remotes) {
      // No remote, or another host: it has no GitHub issues, which is no problem.
      if (typeof remote === "string" || remote.kind !== "github") continue;
      const id = `${remote.repo.owner}/${remote.repo.name}`.toLowerCase();
      if (!repos.has(id)) repos.set(id, { ...(place.name && { name: place.name }), repo: remote.repo });
    }
    return [...repos.values()];
  }

  /** A repository on GitHub came to the folder, or left it, since its trackers were made. */
  private async reposChanged(path: string): Promise<boolean> {
    const project = await this.project(path);
    if (!project.settings.github.on) return false;
    const now = (await this.gitHubRepos(path)).map(({ name }) =>
      sourceId({ source: "github", repo: name }),
    );
    const had = [...project.syncs.keys(), ...project.problems.keys()].filter(
      (id) => id === "github" || id.startsWith("github:"),
    );
    return now.length !== had.length || now.some((id) => !had.includes(id));
  }

  /** Looks for repositories cloned in or removed as often as the issues are read. */
  private lookLater(path: string): void {
    this.looks.get(path)?.();
    const look = async () => {
      if (!this.open.has(path)) return;
      const changed = await this.reposChanged(path).catch(() => false);
      if (!this.open.has(path)) return;
      if (changed) await this.rebuild(path); // which looks again later
      else this.lookLater(path);
    };
    this.looks.set(path, this.deps.later(POLL_MS, () => void look().catch(() => {})));
  }

  /** With the settings as they are now. */
  private async rebuild(path: string): Promise<void> {
    const before = await this.projects.get(path);
    // What waits goes along: its last save may still be on its way to the disk.
    const waiting: Record<string, PendingStatus[]> = {};
    for (const [id, sync] of before?.syncs ?? []) {
      sync.stop();
      waiting[id] = sync.waiting();
    }
    this.start(path, waiting);
    if (this.open.has(path)) await this.watch(path);
    this.deps.changed(path);
  }

  private async build(path: string, carried: Record<string, PendingStatus[]>): Promise<Project> {
    const settings = await this.loadSettings(path);
    const waiting = { ...record(await this.pending.load(path)), ...carried };
    const project: Project = { settings, syncs: new Map(), github: null, problems: new Map() };
    const kept: Record<string, unknown> = { ...waiting };
    const add = (tracker: IssueTracker, repo?: string) => {
      const id = sourceId({ source: tracker.kind, repo });
      const deps: SyncDeps = {
        now: this.deps.now,
        later: this.deps.later,
        changed: () => {
          this.seed(path, project, sync);
          this.deps.changed(path);
        },
        keep: (pending) => {
          // One that was replaced, ending its last request: the new one holds the changes.
          if (this.current.get(path) !== project) return;
          kept[id] = pending;
          this.pending.save(path, kept).catch(() => {}); // it still waits here, until the app quits
        },
      };
      const sync = new IssueSync(tracker, deps, parsePending(waiting[id]), repo);
      project.syncs.set(id, sync);
    };
    if (settings.github.on) {
      const repos = await this.gitHubRepos(path);
      const only = repos.length === 1;
      for (const { name, repo } of repos) {
        try {
          // A Project's field is one repository's choice: with several, a status is open or closed.
          const tracker = await this.deps.github(repo, only ? settings.github.status : null);
          if (only) project.github = tracker;
          add(tracker, name);
        } catch (error) {
          project.problems.set(sourceId({ source: "github", repo: name }), messageOf(error));
        }
      }
    }
    if (settings.linear.on) {
      if (settings.linear.team === null) {
        project.problems.set("linear", "Choose the Linear team whose issues to show.");
      } else {
        try {
          add(await this.deps.linear(settings.linear.team));
        } catch (error) {
          project.problems.set("linear", messageOf(error));
        }
      }
    }
    add(new LocalIssueTracker({ project: path, columns: settings.columns, now: this.deps.now }));
    return project;
  }
}

function named(issue: string, team: string | null): IssueId {
  const found = parseKey(issue, team);
  if (found === null) throw new Error(`${issue} isn't an issue's key: ${KEYS_HINT}`);
  return found;
}

/** Linear with the key kept in the keychain, or else the one in `LINEAR_API_KEY`. */
export async function keyedLinear(
  team: string,
  key: () => Promise<string | null>,
  options: { env?: Record<string, string | undefined>; fetch?: typeof fetch } = {},
): Promise<IssueTracker> {
  const token = (await key()) ?? options.env?.LINEAR_API_KEY?.trim();
  if (!token) {
    throw new ForgeAuthError(
      "No Linear API key. Create a personal API key in Linear's settings and save it in cuadrilla.",
    );
  }
  return new LinearIssueTracker({ token, team, ...(options.fetch && { fetch: options.fetch }) });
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
