// Open as chat, for a pull request opened outside the app: its head is fetched (a fork's too)
// into a local branch, which New chat then starts from, so the chat's worktrees begin at the pull
// request's head. The branch is the pull request's own when it lives in this repo, else
// `pr-<N>`. A local branch of that name is moved forward to the head, kept when it already has
// it, and never rewritten: one with commits of its own is refused.

import { ForgeAuthError, type PullRequest } from "@openfleet/forge";

import { originOf, type PullDeps } from "./forge";
import { headRef } from "./reviews";

export type PullChatResult = { ok: true; branch: string } | { ok: false; error: string };

// A host's branch name that is safe to name here; the agents' own `orch/` branches are not.
const SAFE_BRANCH = /^[A-Za-z0-9._/-]+$/;
const AGENT_BRANCH = /^orch\//;

/** The local branch a pull request is opened on: its own name, or `pr-<N>` for a fork's or one
 *  whose name can't be used here. */
export function chatBranch(pr: Pick<PullRequest, "number" | "sourceBranch" | "fromFork">): string {
  const own = pr.sourceBranch;
  const usable =
    !pr.fromFork &&
    SAFE_BRANCH.test(own) &&
    !AGENT_BRANCH.test(own) &&
    // git's own refusals: a component that starts with a dot or ends in .lock, `..`, `//`, and
    // a name that starts with - or /, or ends in / or a dot.
    !/^[-/]|(^|\/)\.|\.lock(\/|$)|\/$|\.\.|\/\/|\.$/.test(own);
  return usable ? own : `pr-${pr.number}`;
}

/** Whether git exits cleanly for these arguments. */
async function succeeds(deps: PullDeps, args: string[], repoPath: string): Promise<boolean> {
  try {
    await deps.run(args, repoPath);
    return true;
  } catch {
    return false;
  }
}

/** Fetches the pull request's head into its local branch, and names the branch. */
export async function checkoutPull(
  deps: PullDeps,
  repoPath: string,
  number: number,
): Promise<PullChatResult> {
  const remote = await originOf(deps.run, repoPath);
  if (typeof remote === "string") return { ok: false, error: remote };
  let pr: PullRequest;
  try {
    const forge = await deps.forge(remote.kind, remote.host);
    pr = await forge.getPullRequest(remote.repo, number);
  } catch (error) {
    const fallback = `Couldn't read #${number} from ${remote.host}.`;
    return { ok: false, error: error instanceof ForgeAuthError ? error.message : fallback };
  }
  if (pr.state !== "open") {
    return { ok: false, error: `#${number} is ${pr.state}: nothing to open.` };
  }

  const branch = chatBranch(pr);
  const ref = headRef(remote.kind, number);
  const local = `refs/heads/${branch}`;
  if (!(await succeeds(deps, ["rev-parse", "--verify", "--quiet", local], repoPath))) {
    if (await succeeds(deps, ["fetch", "--no-tags", "origin", `${ref}:${local}`], repoPath)) {
      return { ok: true, branch };
    }
    return { ok: false, error: `Couldn't fetch the head of #${number} from origin.` };
  }
  // The branch is here already: kept if it has the head, else moved forward to it (a fetch
  // without + never rewrites a branch, nor moves one checked out in a worktree).
  if (!(await succeeds(deps, ["fetch", "--no-tags", "origin", ref], repoPath))) {
    return { ok: false, error: `Couldn't fetch the head of #${number} from origin.` };
  }
  if (await succeeds(deps, ["merge-base", "--is-ancestor", "FETCH_HEAD", local], repoPath)) {
    return { ok: true, branch };
  }
  if (await succeeds(deps, ["fetch", "--no-tags", "origin", `${ref}:${local}`], repoPath)) {
    return { ok: true, branch };
  }
  return {
    ok: false,
    error:
      `Your branch ${branch} lacks the latest commits of #${number} and couldn't be moved to ` +
      "them: it has commits of its own, or is checked out. Bring it up to date, then try again.",
  };
}
