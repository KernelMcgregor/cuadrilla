// The repositories of a folder (ADR 0019): its own when it is one, else those one level down, as
// VS Code finds them and as the service does (services/agentd, git.repositories_in). They are
// found each time and never stored, so one cloned in later is there too. The page names one by
// its directory; its path stays here.

import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";

import type { GitRunner } from "./git";
import type { SyncStatus } from "./pullSync";
import { readSource } from "./source";

export interface Repo {
  /** Its directory's name, unique in the folder. */
  name: string;
  path: string;
}

/** A repository as Source control lists it. */
export interface RepoSummary {
  name: string;
  /** Null for a detached head. */
  branch: string | null;
  /** The short hash checked out; null before the first commit. */
  head: string | null;
  /** Commits to push and to pull; null without an upstream. */
  ahead: number | null;
  behind: number | null;
  /** How many files have uncommitted changes. */
  changes: number;
  /** Git can't read it: it doesn't trust its owner, or it is damaged. */
  unreadable?: true;
}

const isRepo = (path: string) => existsSync(join(path, ".git"));

export async function findRepos(folder: string): Promise<Repo[]> {
  if (isRepo(folder)) return [{ name: basename(folder), path: folder }];
  const names = await readdir(folder).catch(() => []);
  return names
    .filter((name) => name !== "node_modules" && isRepo(join(folder, name)))
    .sort()
    .map((name) => ({ name, path: join(folder, name) }));
}

/** The path of the folder's repository of that name. Without a name, of its only one; the folder
 *  itself when it holds none, or several to choose from. Null: it has none of that name. */
export async function repoPath(folder: string, name?: unknown): Promise<string | null> {
  const repos = await findRepos(folder);
  if (name === undefined || name === null) return repos.length === 1 ? repos[0].path : folder;
  return repos.find((repo) => repo.name === name)?.path ?? null;
}

/** Each repository with its branch and what it has to push, pull and commit. */
export async function readRepos(run: GitRunner, folder: string): Promise<RepoSummary[]> {
  return Promise.all(
    (await findRepos(folder)).map(async ({ name, path }): Promise<RepoSummary> => {
      const source = await readSource(run, path);
      if (source === null) {
        const nothing = { branch: null, head: null, ahead: null, behind: null, changes: 0 };
        return { name, ...nothing, unreadable: true };
      }
      const { branch, head, ahead, behind, changes } = source;
      return { name, branch, head, ahead, behind, changes: changes.length };
    }),
  );
}

/** The branch the others are compared with, for a repository the service keeps none of: its
 *  origin's default one when it is here too, else the one checked out. */
export async function baseOf(run: GitRunner, repo: string): Promise<string> {
  const read = (...args: string[]) =>
    run(args, repo).then(
      (out) => out.trim(),
      () => "",
    );
  const name = (await read("symbolic-ref", "--short", "refs/remotes/origin/HEAD")).replace(
    /^origin\//,
    "",
  );
  if (name && (await read("rev-parse", "--verify", "--quiet", `refs/heads/${name}`))) return name;
  return (await read("symbolic-ref", "--quiet", "--short", "HEAD")) || "main";
}

/** One status for a folder's repositories: delayed when any is, until the last of them asks
 *  again. */
export function joinStatus(all: SyncStatus[]): SyncStatus {
  const delayed = all.filter((each) => each.delayed);
  const until = delayed.flatMap((each) => each.until ?? []);
  return { delayed: delayed.length > 0, until: until.length > 0 ? Math.max(...until) : null };
}
