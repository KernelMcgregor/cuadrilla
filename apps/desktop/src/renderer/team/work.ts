// What each agent of a chat did (`GET /api/projects/<name>/chats/<id>/team`, core/team_view.py in
// services/agentd): its result, commits, files, time and cost, and the same in a few words.

import { isObject } from "../chat/result";
import { chatPath } from "../chats/api";
import { money } from "../ledger/ledger";

export interface AgentCommit {
  sha: string;
  subject: string;
  /** In a folder of several repositories. */
  repo: string | null;
}

export interface AgentFile {
  path: string;
  /** Null: not known, as for a file only a command wrote. */
  added: number | null;
  removed: number | null;
}

export interface AgentWork {
  agent_id: string;
  role: string;
  parent_id: string | null;
  /** The paths it may edit; null: any. */
  owned_paths: string[] | null;
  repos: string[];
  brief: string | null;
  /** Its latest turn that ended. */
  result: {
    status: string;
    text: string | null;
    answer: { data: unknown; said: string } | null;
    error: string | null;
  } | null;
  commits: AgentCommit[];
  files: AgentFile[];
  worked_seconds: number;
  cost_usd: number | null;
}

/** The agents' work by their ids; null for a body that is none, such as an older service's. */
export function asWork(raw: unknown): Map<string, AgentWork> | null {
  if (!isObject(raw) || !Array.isArray(raw.agents)) return null;
  const agents = (raw.agents as AgentWork[]).filter(
    (each) =>
      typeof each?.agent_id === "string" &&
      [each.commits, each.files, each.repos].every(Array.isArray),
  );
  return new Map(agents.map((each) => [each.agent_id, each]));
}

export const readWork = (chatId: string, project: string) =>
  window.openfleet.agentd.call("GET", `${chatPath(project, chatId)}/team`).then(asWork);

/** Time worked, in minutes and hours: 9 min, 2 h 5 min; "" for none. */
export function worked(seconds: number): string {
  if (seconds <= 0) return "";
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest > 0 ? ` ${rest} min` : ""}`;
}

const many = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** The repositories it works in, of the folder's `total`; none to name when there is one. */
export function places(repos: readonly string[], total: number): string | null {
  if (total < 2) return null;
  // One that changed none, such as the lead or a reviewer, is at home in all of them.
  if (repos.length === 0 || repos.length >= total) {
    return total === 2 ? "both repos" : `all ${total} repos`;
  }
  return repos.join(", ");
}

const VERDICTS = new Map([
  ["approve", "approved"],
  ["changes_requested", "changes requested"],
  ["pass", "passed"],
  ["fail", "failed"],
]);

/** What a reviewer or a tester decided. */
export function verdict(work: AgentWork): string | null {
  const data = work.result?.answer?.data;
  if (!isObject(data) || typeof data.verdict !== "string") return null;
  const said = data.verdict.toLowerCase();
  return VERDICTS.get(said) ?? said.replaceAll("_", " ");
}

/** What it did, fact by fact: "backend", "3 files", "2 commits", "14 min", "$0.62". */
export function facts(work: AgentWork, repos: number): string[] {
  const { files, commits, cost_usd: cost } = work;
  return [
    places(work.repos, repos),
    files.length === 0 ? "no files" : many(files.length, "file"),
    verdict(work) ?? many(commits.length, "commit"),
    worked(work.worked_seconds),
    cost === null ? null : money(cost),
  ].filter((each): each is string => Boolean(each));
}

/** What all of them cost and worked: "$1.53 · 39 min". */
export function inAll(work: Iterable<AgentWork>): string {
  const all = [...work];
  const costs = all.map((each) => each.cost_usd).filter((cost) => cost !== null);
  return [
    costs.length === 0 ? "" : money(costs.reduce((sum, cost) => sum + cost, 0)),
    worked(all.reduce((sum, each) => sum + each.worked_seconds, 0)),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The commit the hash names, whole or short. */
export const commitOf = (commits: readonly AgentCommit[], hash: string) =>
  commits.find((each) => each.sha.startsWith(hash.toLowerCase()));
