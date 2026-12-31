// A pull request of the branch checked out in a repository of your checkout, once Source control has
// pushed it (#781): into the base you picked, with the commit's message. Between any two branches
// is #782's.

import { hostFailure, originOf, type PullDeps } from "./forge";
import { readSource } from "./source";

export interface NewPull {
  base: string;
  title: string;
  body: string;
}

export type NewPullResult =
  { ok: true; number: number; url: string } | { ok: false; error: string };

export async function openBranchPull(
  { run, forge }: Pick<PullDeps, "run" | "forge">,
  repo: string,
  { base, title, body }: NewPull,
): Promise<NewPullResult> {
  const failed = (error: string): NewPullResult => ({ ok: false, error });
  const source = await readSource(run, repo);
  if (source === null) return failed("This folder has no Git.");
  if (source.upstream === null || !source.upstream.startsWith("origin/"))
    return failed("The branch isn't on origin, so it can't have a pull request there.");
  const branch = source.upstream.slice("origin/".length);
  if (branch === base) return failed(`${branch} can't have a pull request into itself.`);
  const remote = await originOf(run, repo);
  if (typeof remote === "string") return failed(remote);
  try {
    const host = await forge(remote.kind, remote.host);
    const pull = await host.createPullRequest(remote.repo, {
      title,
      body,
      sourceBranch: branch,
      targetBranch: base,
    });
    return { ok: true, number: pull.number, url: pull.url };
  } catch (error) {
    return failed(
      hostFailure(
        error,
        `${remote.host} refused a pull request of ${branch} into ${base}: there may be one already, or nothing to merge.`,
      ),
    );
  }
}
