// Where a project's issues come from: its repo's host (the `origin` remote), or a Linear team
// (ADR 0003). Saved per repo under the service's home, <home>/desktop/issue-sources/, as
// layouts are; the IPC handlers read it there, never from the renderer.

import { LinearIssueSource } from "@openfleet/forge";

import { isTeamKey } from "./issueRules";
import { LayoutStore } from "./layouts";

export type IssueSource = { kind: "host" } | { kind: "linear"; team: string };

export const HOST_SOURCE: IssueSource = { kind: "host" };

/** What the Issues panel reads a Linear team through; LinearIssueSource is one. */
export type LinearSource = Pick<
  LinearIssueSource,
  "listIssues" | "getIssue" | "listBlockers" | "currentUser"
>;

/** The source a value names, or null when it names none. */
export function parseIssueSource(value: unknown): IssueSource | null {
  const source = value as { kind?: unknown; team?: unknown } | null;
  if (source?.kind === "host") return HOST_SOURCE;
  if (source?.kind === "linear" && isTeamKey(source.team)) {
    return { kind: "linear", team: source.team };
  }
  return null;
}

export class IssueSourceStore {
  private readonly files: LayoutStore;

  constructor(home: string) {
    this.files = new LayoutStore(home, "issue-sources");
  }

  /** The repo's source: its host unless a Linear team was saved. */
  async load(repo: string): Promise<IssueSource> {
    return parseIssueSource(await this.files.load(repo)) ?? HOST_SOURCE;
  }

  save(repo: string, value: unknown): Promise<void> {
    const source = parseIssueSource(value);
    if (source === null) return Promise.reject(new Error("not an issue source"));
    return this.files.save(repo, source);
  }
}

/** Linear signed in with the key in `LINEAR_API_KEY`; throws `ForgeAuthError` without one. */
export async function envLinear(): Promise<LinearSource> {
  return LinearIssueSource.fromEnv(process.env);
}
