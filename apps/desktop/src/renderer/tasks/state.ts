// The live state as the IDE reads it: the part of agentd's `/api/state` body its screens use
// (`state()` in services/agentd/src/agentd/web/app.py, an agent's fields from `view()` in
// core/views.py).

import { asOvernight, type OvernightView } from "../overnight/overnight";

export type AgentStatus = "running" | "waiting" | "new" | "done" | "failed" | "stopped" | "skipped";

export interface ContextView {
  tokens: number | null;
  window: number | null;
  percent: number | null;
  compacted: boolean;
}

export interface AgentView {
  id: string;
  project: string;
  name: string;
  /** Its chat's title, on the lead of one; null or missing: it leads none, or an older agentd. */
  title?: string | null;
  role: string;
  /** What it is for, in one line; null or missing: not said, or an older agentd. */
  purpose?: string | null;
  provider: string;
  /** What the next turn runs with: the agent's own, else its project's or the default. */
  model: string | null;
  effort: string | null;
  parent_id: string | null;
  status: AgentStatus;
  /** Its working directory: its own worktree, or the checkout it shares. */
  cwd: string;
  /** Whether that worktree has a `.claude/launch.json`: the IDE shows its preview then. */
  launch_config?: boolean;
  branch: string | null;
  /** What that started from; null: the project's base branch. Older agentd: none. */
  base_ref?: string | null;
  /** The only paths it may edit, relative to its worktree; null: no restriction. */
  owned_paths?: string[] | null;
  /** The provider's conversation, null before its first turn. */
  session_id: string | null;
  /** The user has it taken over: no turn of it starts until it is handed back. */
  paused_by_user: boolean;
  /** Its agents (at any depth) with a turn running or queued. */
  children_running: number;
  queued_runs: number;
  context: ContextView | null;
  /** The repositories of its own workspace, in a folder that holds several (ADR 0024). */
  repos?: RepoView[];
}

/** A repository of a chat's workspace, as of the last edit or turn. */
export interface RepoView {
  name: string;
  /** The chat's branch in it, and what that started from. */
  branch: string;
  base: string;
  /** The chat changed it. */
  changed: boolean;
  added: number;
  removed: number;
}

export interface ProjectView {
  name: string;
  path: string;
  base_branch: string;
  /** False: the folder is no repository itself; `repos` says whether it holds some. */
  git?: boolean;
  /** Its repositories (ADR 0019); older agentd: none. */
  repos?: { name: string; path: string; branch: string | null }[];
  /** The system refuses to let the service read the folder, so `git` and `repos` say nothing;
   *  older agentd: none. */
  refused?: boolean;
  /** The program its chats run on unless they name one; older agentd: none. */
  default_provider?: string;
  /** When its map last changed (.knowledge/map/); null or missing: it has none, or an older agentd. */
  map?: string | null;
  agents: AgentView[];
}

/** The repositories a folder holds when it is none itself (ADR 0019). Not its own: one made in the
 *  folder outside the app is among `repos` while `git` is still false, until Initialize Git takes
 *  it over. */
export const childRepos = (project: ProjectView | null | undefined) =>
  project?.git === false ? (project.repos ?? []).filter((repo) => repo.path !== project.path) : [];

/** The entry a memory card proposes. */
export interface MemoryEntry {
  title?: string;
  body?: string;
  type?: string;
  topic?: string;
  /** From the owner's corrections (core/corrections.py). */
  learned?: boolean;
  /** The curator's run it is from (memories.propose_curated). */
  run?: number;
}

/** The entry of a memory card; null: the decision is of another kind. */
export const memoryEntry = (decision: DecisionView): MemoryEntry | null =>
  decision.kind === "memory" ? ((decision.candidate ?? null) as MemoryEntry | null) : null;

/** A quick action's card (`card_of` in services/agentd/src/agentd/core/quick_actions.py). */
export interface QuickAction {
  action: string;
  heading: string;
  /** Its button, and the answer that does it. */
  confirm: string;
  /** Why it asks: "Your profile asks before pull requests." */
  asks: string;
  /** The pull requests' or the commits'; null: it has none. */
  title: string | null;
  body: string | null;
  repos: QuickActionRepo[];
  commands: string[];
  /** Goes with the answer, which is for the card as you saw it. */
  version: string;
}

/** An issue's card (`card_of` in services/agentd/src/agentd/core/issue_actions.py). */
export interface IssueAction {
  action: string;
  heading: string;
  /** Its button, and the answer that does it. */
  confirm: string;
  /** Why it asks: "Your profile asks before something is posted as you." */
  asks: string;
  where: {
    source: string;
    name: string;
    /** "GitHub", or what the project's own issues are called. */
    host: string;
    /** What it is for everyone: `github.com/my-org/web`. */
    at: string;
    /** Whether anyone can read it there; null: not known. */
    public: boolean | null;
    /** The labels there are; null: any can be given. */
    labels: string[] | null;
  };
  /** The issue it changes, as it is now; null for a new one. */
  issue: { label: string; title: string; body: string; labels: string[]; state: string; url: string | null } | null;
  /** The draft; null: it has none, or that stays as it is. */
  title: string | null;
  body: string | null;
  labels: string[];
  /** The labels taken off. */
  unlabel: string[];
  /** An epic's. */
  issues: IssueDraft[];
  /** Goes with the answer, which is for the card as you saw it. */
  version: string;
}

export interface IssueDraft {
  title: string;
  body: string;
  labels: string[];
  /** Others of them, by number from 1. */
  blocked_by: number[];
}

export interface QuickActionRepo {
  /** Null: the project's only one. */
  name: string | null;
  source: string | null;
  target: string | null;
  commits: number | null;
  files: number | null;
  /** The files, commits or pull request it is about. */
  names: string[];
  notes: string[];
  /** Your checkout, where its files change. */
  checkout: string | null;
  /** Why there is nothing to do here; the rest is null then. */
  skipped: string | null;
}

/** A change's outside the code (`card_of` in services/agentd/src/agentd/outside_changes.py). */
export interface OutsideChange {
  heading: string;
  /** Its button, and the answer that does it. */
  confirm: string;
  /** Why it asks: "Production always asks." */
  asks: string;
  connection: string;
  /** `test`, or `production`. */
  environment: string;
  tool: string;
  /** The call's, as JSON, less what looks like a secret (`hidden`: something did). */
  arguments: string;
  hidden: boolean;
  /** The agent's words; null: it gave none. */
  setting: string | null;
  /** Null: it couldn't be read. */
  before: string | null;
  /** From the call; null: the agent didn't say which argument it is. */
  after: string | null;
  /** Where the call has it, and how many values it sets besides; absent from an older service. */
  argument?: string | null;
  others?: number;
  affects: string | null;
  /** Goes with the answer, which is for the card as you saw it. */
  version: string;
}

export interface DecisionView {
  id: number;
  agent_id: string;
  /** `open` while it waits for an answer; the state lists only open ones. */
  state?: string;
  // What the Inbox shows (`list_decisions` in services/agentd/src/agentd/service.py).
  project?: string | null;
  question?: string;
  options?: string[];
  recommendation?: string | null;
  created_at?: string;
  /** `plan`: a plan review; `memory`: a memory card; `quick_action`: what a lead asks to do on your
   *  checkouts (chat/QuickActionCard.tsx); `issue_action`: an issue to file or change
   *  (chat/IssueCard.tsx); `outside_change`: a change in a service (chat/OutsideChangeCard.tsx);
   *  null: a question or a question card. */
  kind?: string | null;
  /** A plan review: the plan file it is about. */
  plan_path?: string | null;
  /** Every question, the first one included; several for a question card. */
  questions?: { question: string; options: string[]; recommendation: string | null }[];
  /** A memory card: the entry proposed; a quick action, an issue or a change outside the code: its card. */
  candidate?: MemoryEntry | QuickAction | IssueAction | OutsideChange | null;
  agent_name?: string;
  /** `archived` (an answer restores it), `gone`, or null. */
  agent_state?: string | null;
  /** What happens until it is answered; older agentd: none. */
  without_answer?: string;
}

export interface ProviderView {
  name: string;
  /** Its name as people know it ("Claude Code"); older agentd: none. */
  label?: string;
  models: { value: string; label: string; vendor?: string }[];
  efforts: string[];
  /** Installed and signed in, or not checked yet: a chat can run on it. Older agentd: none. */
  usable?: boolean;
}

/** The stored model and effort settings: yours, and each folder's (`settings.py`). */
export interface SettingsView {
  global?: Record<string, unknown>;
  projects?: Record<string, Record<string, unknown>>;
}

/** A server that runs for a chat, on one of its ports (`running_servers` in
 *  services/agentd/src/agentd/core/ports.py). */
export interface ServerView {
  /** The chat's id: its lead's. */
  chat: string;
  project: string | null;
  port: number;
  /** `http://localhost:<port>`. */
  url: string;
  /** The program's. */
  name: string | null;
  pid: number | null;
  /** An agent's id, `user`, or null when it could not be told. */
  started_by: string | null;
  /** The name of the project's run command that started it; null for another. Older agentd: none. */
  run?: string | null;
  since: string | null;
}

/** A chat whose change waits for you to try it (`ready_to_test` in agentd's core/ready.py). */
export interface ReadyView {
  chat: string;
  project: string | null;
  /** The checks that made it ready, and when they ended. */
  round: number;
  since: string | null;
  /** Its Preview starts by itself. */
  preview: boolean;
  /** Who commits, by the profile: `you` or `step`. */
  commits: string;
}

export interface LiveState {
  projects: ProjectView[];
  archived: string[];
  decisions: DecisionView[];
  providers: ProviderView[];
  settings?: SettingsView;
  /** Older agentd: none. */
  servers: ServerView[];
  /** Older agentd: none. */
  ready?: ReadyView[];
  /** Overnight mode (overnight/overnight.ts); older agentd: none. */
  overnight?: OvernightView;
}

const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

/** The state from what the main process passed on, or null for anything without projects. */
export function asLiveState(raw: unknown): LiveState | null {
  if (typeof raw !== "object" || raw === null) return null;
  const body = raw as Record<string, unknown>;
  if (!Array.isArray(body.projects)) return null;
  const overnight = asOvernight(body.overnight);
  return {
    projects: body.projects as ProjectView[],
    archived: list<string>(body.archived),
    decisions: list<DecisionView>(body.decisions),
    providers: list<ProviderView>(body.providers),
    ...(typeof body.settings === "object" &&
      body.settings !== null && { settings: body.settings as SettingsView }),
    servers: list<ServerView>(body.servers).filter(
      (each) => typeof each?.chat === "string" && typeof each.port === "number",
    ),
    ready: list<ReadyView>(body.ready).filter((each) => typeof each?.chat === "string"),
    ...(overnight !== null && { overnight }),
  };
}
