// The branches of a repository for Source control: the local ones and those only a remote has, and
// Switch, New branch, Rename and Delete. A name from the page is looked up among the branches there
// are at that moment. A chat's branch (`owned`) is left to its agents, who work on it in a worktree.

import { existsSync } from "node:fs";

import { folderState } from "./folders";
import { type GitRunner, parseWorktrees } from "./git";
import type { SourceControl, SyncResult } from "./source";

export interface LocalBranch {
  name: string;
  /** The whole hash of its last commit. */
  head: string;
  /** Checked out in this folder. */
  current: boolean;
  /** Checked out in another worktree. */
  worktree: boolean;
  /** Its name on origin, if it is there: of the branch it tracks, else its own. */
  pushed: string;
}

/** The newest commit first, in both lists. */
export interface BranchList {
  local: LocalBranch[];
  /** Those on a remote (`origin/fix-login`) with no local branch of that name or tracking them. */
  remote: { name: string; head: string }[];
}

const ORIGIN = "refs/remotes/origin/";

const FORMAT = [
  "refname",
  "objectname",
  "HEAD",
  "worktreepath",
  "upstream",
  "symref",
]
  .map((field) => `%(${field})`)
  .join("%00");

/** Null when the folder has no Git. */
export async function readBranches(run: GitRunner, folder: string): Promise<BranchList | null> {
  const args = ["for-each-ref", "--sort=-committerdate", `--format=${FORMAT}`];
  const text = await run([...args, "refs/heads", "refs/remotes"], folder).catch(() => null);
  if (text === null) return null;
  const refs = text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.split("\0"));
  const local: LocalBranch[] = [];
  const known = new Set<string>();
  for (const [ref, head, here, tree, upstream] of refs) {
    if (!ref.startsWith("refs/heads/")) continue;
    const name = ref.slice("refs/heads/".length);
    // Only plumbing makes one, and git's commands would take it for an option.
    if (name.startsWith("-")) continue;
    const current = here === "*";
    const pushed = upstream.startsWith(ORIGIN) ? upstream.slice(ORIGIN.length) : name;
    local.push({ name, head, current, worktree: tree !== "" && !current, pushed });
    known.add(upstream);
  }
  const names = new Set(local.map(({ name }) => name));
  const remote = refs.flatMap(([ref, head, , , , symref]) => {
    if (!ref.startsWith("refs/remotes/") || symref !== "" || known.has(ref)) return [];
    const name = ref.slice("refs/remotes/".length);
    return names.has(name.slice(name.indexOf("/") + 1)) ? [] : [{ name, head }];
  });
  return { local, remote };
}

/** Where the branch is checked out, as git says; null when it is nowhere, or no longer there. */
export async function worktreeOf(
  run: GitRunner,
  folder: string,
  branch: string,
): Promise<string | null> {
  const text = await run(["worktree", "list", "--porcelain"], folder).catch(() => "");
  const path = parseWorktrees(text).find((each) => each.branch === branch)?.path;
  return path !== undefined && existsSync(path) ? path : null;
}

/** The branches the agents of the folder's project work on, from the live state. */
export function chatBranches(state: unknown, folder: string): ReadonlySet<string> {
  const { projects = [] } = (folderState(state, folder) ?? {}) as {
    projects?: { agents?: { branch?: unknown; repos?: { branch?: unknown }[] }[] }[];
  };
  const found = projects
    .flatMap((project) => project.agents ?? [])
    .flatMap((agent) => [agent.branch, ...(agent.repos ?? []).map((repo) => repo.branch)]);
  return new Set(found.filter((name): name is string => typeof name === "string" && name !== ""));
}

const gone = (name: string) => `There is no branch ${name} now.`;

export class Branches {
  /** `run` reads; `act` changes something, and gives git's reason when it fails. */
  constructor(
    private readonly source: SourceControl,
    private readonly run: GitRunner,
    private readonly act: GitRunner,
  ) {}

  read(folder: string): Promise<BranchList | null> {
    return readBranches(this.run, folder);
  }

  /** Checks out a local branch, or a new one that tracks the remote's (`origin/fix-login`). */
  switch(folder: string, name: string, owned: ReadonlySet<string>): Promise<SyncResult> {
    return this.source.alone(folder, async () => {
      const list = await this.read(folder);
      const branch = list?.local.find((each) => each.name === name);
      if (branch === undefined) {
        if (!list?.remote.some((each) => each.name === name)) return gone(name);
        await this.act(["switch", "--track", name], folder);
        return null;
      }
      const refused = kept(branch, owned);
      if (refused !== null) return refused;
      await this.act(["switch", "--no-guess", name], folder);
      return null;
    });
  }

  /** A new branch from the commit checked out, switched to. */
  create(folder: string, name: string): Promise<SyncResult> {
    return this.source.alone(folder, async () => {
      const wanted = name.trim();
      const refused = await this.refusedName(folder, wanted);
      if (refused !== null) return refused;
      await this.act(["switch", "-c", wanted], folder);
      return null;
    });
  }

  rename(
    folder: string,
    name: string,
    to: string,
    owned: ReadonlySet<string>,
  ): Promise<SyncResult> {
    return this.source.alone(folder, async () => {
      const wanted = to.trim();
      const branch = (await this.read(folder))?.local.find((each) => each.name === name);
      if (branch === undefined) return gone(name);
      const refused = kept(branch, owned) ?? (await this.refusedName(folder, wanted));
      if (refused !== null) return refused;
      const upstream = await this.run(
        ["for-each-ref", "--format=%(upstream:lstrip=3)", `refs/heads/${name}`],
        folder,
      );
      await this.act(["branch", "-m", name, wanted], folder);
      // A push refuses an upstream of another name: the branch is to be published under its new one.
      if (upstream.trim() === name) await this.act(["branch", "--unset-upstream", wanted], folder);
      return null;
    });
  }

  /** How many commits no other branch or tag has, here or on a remote: a delete would lose them.
   *  One that only a stash or a worktree without a branch has counts too.
   *  Null when there is no such branch. */
  async onlyOn(folder: string, name: string): Promise<number | null> {
    if (!(await this.read(folder))?.local.some((each) => each.name === name)) return null;
    const others = ["--not", `--exclude=${name}`, "--branches", "--remotes", "--tags"];
    const out = await this.run(["rev-list", "--count", `refs/heads/${name}`, ...others], folder);
    return Number(out.trim());
  }

  /** Deletes the local branch, if its last commit is still `head`, the one you were asked about. */
  remove(
    folder: string,
    name: string,
    head: string,
    owned: ReadonlySet<string>,
  ): Promise<SyncResult> {
    return this.source.alone(folder, async () => {
      const branch = (await this.read(folder))?.local.find((each) => each.name === name);
      if (branch === undefined) return gone(name);
      if (branch.current) return `${name} is checked out.`;
      const refused = kept(branch, owned);
      if (refused !== null) return refused;
      if (branch.head !== head) return `${name} has moved: look at it again.`;
      // Not `branch -D`, which would lose a commit made since the look above.
      await this.act(["update-ref", "-d", `refs/heads/${name}`, head], folder);
      // Its upstream, if it had one: a new branch of this name starts without.
      await this.run(["config", "--remove-section", `branch.${name}`], folder).catch(() => {});
      return null;
    });
  }

  /** Why there can be no new branch of this name, or null. */
  private async refusedName(folder: string, name: string): Promise<string | null> {
    if (name === "") return "Give the branch a name.";
    // `check-ref-format --branch` would take `@{-1}` for the last branch: the ref says it whole.
    const isValid =
      !name.startsWith("-") &&
      name !== "HEAD" &&
      (await this.run(["check-ref-format", `refs/heads/${name}`], folder).then(
        () => true,
        () => false,
      ));
    if (!isValid) return `${name} can't be a branch's name.`;
    const taken = (await this.read(folder))?.local.some((each) => each.name === name);
    return taken ? `There is a branch ${name} already.` : null;
  }
}

/** Why the branch is not yours to change here, or null. */
function kept(branch: LocalBranch, owned: ReadonlySet<string>): string | null {
  if (owned.has(branch.name)) return `${branch.name} is a chat's branch.`;
  return branch.worktree ? `${branch.name} is checked out in another worktree.` : null;
}
