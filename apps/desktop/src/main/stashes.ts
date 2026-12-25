// The stashes of a repository for Source control: Stash puts every uncommitted change away, new
// files too, Apply puts one back and keeps it, Drop deletes one. A stash is known by its hash, not
// by its place: the repository's worktrees share the list, so an agent may move it.

import { existsSync } from "node:fs";
import { join } from "node:path";

import type { GitRunner } from "./git";
import {
  conflicted,
  parseStatus,
  readStashes,
  type SourceControl,
  statusOf,
  type SyncResult,
  topOf,
} from "./source";

const GONE = "That stash is gone.";

export class Stashes {
  /** `run` reads; `act` changes something, and gives git's reason when it fails. */
  constructor(
    private readonly source: SourceControl,
    private readonly run: GitRunner,
    private readonly act: GitRunner,
  ) {}

  /** Puts away what is staged, what isn't and the new files. A repository inside this one, such as
   *  a worktree, stays: git leaves it alone. */
  push(folder: string): Promise<SyncResult> {
    return this.source.alone(folder, async () => {
      const conflict = await this.conflict(folder);
      if (conflict !== null) return conflict;
      const { changes } = parseStatus(await statusOf(this.run, folder));
      const top = await topOf(this.run, folder);
      // Of those repositories alone, git would make an empty stash.
      const own = changes.filter(
        ({ path }) => !path.endsWith("/") || !existsSync(join(top, path, ".git")),
      );
      if (own.length === 0) return "There is nothing to stash.";
      await this.act(["stash", "push", "--include-untracked"], folder);
      return null;
    });
  }

  /** Puts a stash's changes back, staged ones as staged where they still can be. */
  apply(folder: string, hash: string): Promise<SyncResult> {
    return this.source.alone(folder, async () => {
      if (!(await this.has(folder, hash))) return GONE;
      // Git would refuse, in words about an index.
      const already = await this.conflict(folder);
      if (already !== null) return already;
      const apply = (...options: string[]) =>
        this.act(["stash", "apply", ...options, hash], folder);
      try {
        await apply("--index").catch((error: unknown) => {
          // Refused before anything changed; any other failure is the answer. The words are git's,
          // in English (runGitRemote): were they to change, the refusal itself would show.
          if (!String(error).includes("without --index")) throw error;
          return apply();
        });
      } catch (error) {
        // Put back, with conflicts: git says so elsewhere than in its reason.
        const conflict = await this.conflict(folder);
        if (conflict !== null) return conflict;
        throw error;
      }
      return null;
    });
  }

  drop(folder: string, hash: string): Promise<SyncResult> {
    return this.source.alone(folder, async () => {
      const place = (await readStashes(this.run, folder)).findIndex((each) => each.hash === hash);
      if (place === -1) return GONE;
      const said = await this.act(["stash", "drop", `stash@{${place}}`], folder);
      const dropped = /\(([0-9a-f]{40,})\)/.exec(said)?.[1];
      if (dropped === undefined || dropped === hash) return null;
      // Another was stashed since the look above, from a worktree: the one dropped goes back.
      const subject = (await this.run(["log", "-1", "--format=%s", dropped], folder)).trim();
      await this.act(["stash", "store", "-m", subject, dropped], folder);
      return "The stashes have changed: look at them again.";
    });
  }

  private async has(folder: string, hash: string): Promise<boolean> {
    return (await readStashes(this.run, folder)).some((each) => each.hash === hash);
  }

  /** The first file in conflict, in words, or null. */
  private async conflict(folder: string): Promise<string | null> {
    const status = parseStatus(await this.run(["status", "--porcelain=v2", "-z"], folder));
    const change = status.changes.find((each) => each.unstaged === "conflicted");
    return change === undefined ? null : conflicted(change.path);
  }
}
