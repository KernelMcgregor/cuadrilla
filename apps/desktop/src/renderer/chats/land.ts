// How a chat's work can land (`GET /api/projects/<name>/chats/<id>/land`, core/land.py in
// services/agentd), and what each way would do to it, in words.

import { mac } from "../palette/keys";
import { shortBranch } from "../source/shortBranch";
import { pullOf, type Drafts, type RepoDraft } from "./OpenPull";

export type Way = "pull" | "merge" | "push";

export interface LandRepo extends RepoDraft {
  /** The commit that would land, and the one its base is at. */
  head: string;
  tip: string | null;
  remote: string | null;
  /** "GitHub" or "GitLab"; null for another host, or none. */
  host: string | null;
  /** The base is on the remote, which it is pushed to. */
  pushes: boolean;
  /** Commits of yours on the base that aren't pushed, which go along. */
  unpushed: number;
  /** The base has commits the branch lacks. */
  moved: boolean;
  /** The files that both changed in ways Git can't join; an older service has none. */
  conflicts?: string[];
  /** The merge of these is not finished in the chat's worktree. */
  merging?: boolean;
  /** Why it can't be merged, or pushed; null: it can. */
  merge: string | null;
  push: string | null;
}

export interface LandOptions extends Drafts {
  repos: LandRepo[];
  /** The profile's way. */
  how: "pull_request" | "merge";
  /** The base you chose; null: the chat's own. */
  chosen: string | null;
  /** The branches under the chat's own, each on the next. */
  stack: { branch: string; chat: string | null }[];
  /** The other chats, to stack work on. */
  chats: { id: string; title: string; branch: string }[];
}

export function asOptions(raw: unknown): LandOptions | null {
  const body = raw as LandOptions | null;
  return Array.isArray(body?.repos) && Array.isArray(body?.stack) ? body : null;
}

/** The repositories whose commits have yet to land. */
export const toLand = <T extends RepoDraft>(repos: readonly T[]): T[] =>
  repos.filter((repo) => !repo.landed && repo.commits > 0 && repo.pull_request?.state !== "merged");

/** Whether Land has something to do, or to say about what is not committed. */
export const canLand = (repos: readonly RepoDraft[]): boolean =>
  toLand(repos).length > 0 ||
  repos.some((repo) => repo.uncommitted > 0 && !repo.landed && repo.pull_request?.state !== "merged");

/** "main", or null when it isn't the same in every repository. */
export function oneBase(repos: readonly LandRepo[]): string | null {
  const bases = new Set(repos.map((repo) => repo.base));
  return bases.size === 1 ? [...bases][0] : null;
}

export interface WayView {
  way: Way;
  title: string;
  about: string;
  /** What git runs, or the pull requests there are. */
  detail: string;
  /** A few words for why it can't be done; null: it can. */
  tag: string | null;
  /** The button that does it. */
  act: string;
}

const list = (words: readonly string[]) => new Intl.ListFormat("en").format(words);
const unique = (words: readonly string[]) => [...new Set(words)];
const inRepos = (n: number) => (n === 1 ? "" : ` ${n} repos`);

/** What a pull request still needs: to be opened, to leave draft, or to be looked at. */
export function pullStep(repos: readonly LandRepo[]): "open" | "ready" | "show" {
  const pulls = repos.map(pullOf);
  if (pulls.some((pull) => pull === null)) return "open";
  return pulls.some((pull) => pull?.draft) ? "ready" : "show";
}

/** The three ways, for the repositories that have something to land: one at least. */
export function waysOf(repos: readonly LandRepo[]): WayView[] {
  const base = oneBase(repos) ?? "each base";
  const branches = list(unique(repos.map((repo) => shortBranch(repo.branch))));
  const refs = unique(repos.map((repo) => repo.branch)).join(", ");
  const several = repos.length > 1;
  const pushes = repos.some((repo) => repo.pushes);
  const remote = repos.find((repo) => repo.pushes)?.remote ?? "";
  const here = mac() ? "on this Mac" : "on this computer";
  const own = repos.reduce((sum, repo) => sum + repo.unpushed, 0);
  const along =
    own === 0
      ? ""
      : ` ${own} ${own === 1 ? "commit" : "commits"} on ${base} that you haven't pushed ${own === 1 ? "goes" : "go"} along.`;
  /** The first reason, whole under the way; the tag only says that there is one. */
  const why = (way: "merge" | "push") => repos.map((repo) => repo[way]).find((said) => said !== null);

  const step = pullStep(repos);
  const count = repos.filter((repo) => (step === "open" ? pullOf(repo) === null : pullOf(repo)?.draft)).length;
  const there = repos.flatMap((repo) => {
    const pull = pullOf(repo);
    return pull === null ? [] : [[repo.name, `#${pull.number ?? ""}`].filter(Boolean).join(" ")];
  });
  const host = repos.find((repo) => repo.host !== null)?.host;
  const noPull = repos.find((repo) => pullOf(repo) === null && repo.blocked !== null)?.blocked;
  const pull: WayView = {
    way: "pull",
    title: several ? "Open pull requests" : "Open a pull request",
    about: noPull ?? `${several ? "One per changed repo, for" : "For"} review${host ? ` on ${host}` : ""}.`,
    detail:
      there.length === 0
        ? ""
        : step === "ready"
          ? `${there.join(" · ")} exist${there.length === 1 ? "s as a draft: mark it" : " as drafts: mark them"} ready`
          : `${there.join(" · ")} ${there.length === 1 ? "is" : "are"} there already`,
    tag: noPull ? "not possible" : null,
    act:
      step === "open"
        ? count > 1
          ? `Open ${count} pull requests…`
          : "Open pull request…"
        : step === "ready"
          ? `Mark ${count > 1 ? `${count} ` : ""}ready`
          : there.length > 1
            ? "Show pull requests"
            : "Show pull request",
  };

  const closes = repos.filter((repo) => pullOf(repo)?.base === repo.base).map((repo) => pullOf(repo)!);
  const kind = closes.every((each) => each.draft) ? "draft" : "pull request";
  const merge: WayView = {
    way: "merge",
    title: `Merge into ${base}`,
    about:
      why("merge") ??
      `Merges ${branches} into ${base} ${here}${pushes ? ` and pushes ${base}` : ""}. No pull request.${
        closes.length === 0 || !pushes
          ? ""
          : closes.length === 1
            ? ` The ${kind} closes as merged.`
            : ` The ${kind}s close as merged.`
      }${along}`,
    detail: `git merge --no-ff ${refs}${pushes ? ` → git push ${remote} ${base}` : ""}`,
    tag: why("merge") ? "not possible" : null,
    act: `Merge${inRepos(repos.length)} into ${base}`,
  };

  const moved = repos.filter((repo) => repo.moved);
  const pushTag = why("push")
    ? moved.length > 0 && !why("merge")
      ? `not possible: ${oneBase(moved) ?? "a base"} moved`
      : "not possible"
    : null;
  const push: WayView = {
    way: "push",
    title: `Push to ${base}`,
    about:
      (moved.length > 0 && !why("merge") ? null : why("push")) ??
      `Only when ${base} hasn't moved: a fast-forward, no merge commit.${pushTag ? "" : along}`,
    detail: pushes ? `git push ${remote} ${refs}:${base}` : `git merge --ff-only ${refs}`,
    tag: pushTag,
    act: `Push${inRepos(repos.length)} to ${base}`,
  };
  return [pull, merge, push];
}
