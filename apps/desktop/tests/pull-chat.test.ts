// Open as chat on the real adapters, answering from recorded responses
// (./fixtures/forge/reviews.json), with a fake git: no test reaches a host or a repo.

import { type Forge, ForgeAuthError, GitHubForge, GitLabForge } from "@openfleet/forge";
import { type FakeFetch, fakeFetch, type Recording } from "@openfleet/forge/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PullDeps } from "../src/main/forge";
import { chatBranch, checkoutPull } from "../src/main/pullChat";
import recordings from "./fixtures/forge/reviews.json";

type Kind = "github" | "gitlab";
const SCENARIOS = recordings as unknown as Record<Kind, Record<string, Recording[]>>;
const REMOTE = {
  github: "git@github.com:my-org/my-app.git\n",
  gitlab: "https://gitlab.com/my-group/my-app.git\n",
};

let fake: FakeFetch | null = null;

afterEach(() => {
  fake?.assertAllUsed();
  fake = null;
});

function recordedForge(kind: Kind, scenario: string): Forge {
  const found = SCENARIOS[kind][scenario];
  if (!found) throw new Error(`No scenario ${scenario}`);
  if (kind === "github") {
    fake = fakeFetch("https://api.github.com", found);
    return new GitHubForge({ token: "placeholder-token", fetch: fake.fetch });
  }
  fake = fakeFetch("https://gitlab.com/api/v4", found);
  return new GitLabForge({ token: "placeholder-token", fetch: fake.fetch });
}

/** Deps whose git answers the origin remote and records the rest; `fail` gives the commands
 *  that fail, matched on their whole arguments. */
function deps(kind: Kind, scenario: string, fail: string[][] = []): PullDeps & { git: string[][] } {
  const git: string[][] = [];
  return {
    git,
    run: vi.fn(async (args: string[]) => {
      if (args[0] === "remote") return REMOTE[kind];
      git.push(args);
      if (fail.some((each) => each.join(" ") === args.join(" "))) {
        throw new Error(`git ${args[0]} failed`);
      }
      return "";
    }),
    forge: vi.fn(async () => recordedForge(kind, scenario)),
    now: () => 0,
  };
}

const HAS_BRANCH = (branch: string) => ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`];
// GitLab's !7, from a branch of this repo.
const THEIRS = "feat/dark-theme";
const INTO = `merge-requests/7/head:refs/heads/${THEIRS}`;
const BEHIND = ["merge-base", "--is-ancestor", "FETCH_HEAD", `refs/heads/${THEIRS}`];

describe("chatBranch", () => {
  it("is the pull request's own branch when it is in this repo and can be named here", () => {
    const pr = { number: 7, fromFork: false };
    expect(chatBranch({ ...pr, sourceBranch: "feat/dark-theme" })).toBe("feat/dark-theme");
    expect(chatBranch({ ...pr, sourceBranch: "orch/worker-9c8d" })).toBe("pr-7");
    expect(chatBranch({ ...pr, sourceBranch: "-x" })).toBe("pr-7");
    expect(chatBranch({ ...pr, sourceBranch: "a..b" })).toBe("pr-7");
    expect(chatBranch({ ...pr, sourceBranch: "fix.lock" })).toBe("pr-7");
    expect(chatBranch({ ...pr, sourceBranch: "fix.lock/login" })).toBe("pr-7");
    expect(chatBranch({ ...pr, sourceBranch: "a/.b" })).toBe("pr-7");
    expect(chatBranch({ ...pr, sourceBranch: ".hidden" })).toBe("pr-7");
    expect(chatBranch({ ...pr, sourceBranch: "v1.2/fix" })).toBe("v1.2/fix");
    expect(chatBranch({ ...pr, sourceBranch: "fix login" })).toBe("pr-7");
  });

  it("is pr-<N> for a fork's, whose name may be any of this repo's", () => {
    expect(chatBranch({ number: 8, fromFork: true, sourceBranch: "main" })).toBe("pr-8");
  });
});

describe("checkoutPull", () => {
  it("fetches a new branch at the head, named as the pull request's", async () => {
    const d = deps("gitlab", "getPullRequest", [HAS_BRANCH("feat/dark-theme")]);
    expect(await checkoutPull(d, "/work/my-app", 7)).toEqual({
      ok: true,
      branch: "feat/dark-theme",
    });
    expect(d.git).toEqual([
      HAS_BRANCH("feat/dark-theme"),
      ["fetch", "--no-tags", "origin", "merge-requests/7/head:refs/heads/feat/dark-theme"],
    ]);
  });

  it("fetches a fork's head into pr-<N>", async () => {
    const d = deps("github", "getPullRequest", [HAS_BRANCH("pr-8")]);
    const pr = await recordedForge("github", "getPullRequest").getPullRequest(
      { owner: "my-org", name: "my-app" } as never,
      8,
    );
    const fork = { getPullRequest: async () => ({ ...pr, fromFork: true }) };
    d.forge = vi.fn(async () => fork as never);
    expect(await checkoutPull(d, "/work/my-app", 8)).toEqual({ ok: true, branch: "pr-8" });
    expect(d.git).toEqual([
      HAS_BRANCH("pr-8"),
      ["fetch", "--no-tags", "origin", "pull/8/head:refs/heads/pr-8"],
    ]);
  });

  it("keeps a branch that already has the head, and moves nothing", async () => {
    const d = deps("gitlab", "getPullRequest");
    expect(await checkoutPull(d, "/work/my-app", 7)).toEqual({ ok: true, branch: THEIRS });
    expect(d.git).toEqual([
      HAS_BRANCH(THEIRS),
      ["fetch", "--no-tags", "origin", "merge-requests/7/head"],
      ["merge-base", "--is-ancestor", "FETCH_HEAD", `refs/heads/${THEIRS}`],
    ]);
  });

  it("moves a branch that is behind forward to the head", async () => {
    const d = deps("gitlab", "getPullRequest", [BEHIND]);
    expect(await checkoutPull(d, "/work/my-app", 7)).toEqual({ ok: true, branch: THEIRS });
    expect(d.git.at(-1)).toEqual(["fetch", "--no-tags", "origin", INTO]);
  });

  it("never rewrites a branch with commits of its own", async () => {
    const d = deps("gitlab", "getPullRequest", [BEHIND, ["fetch", "--no-tags", "origin", INTO]]);
    const result = await checkoutPull(d, "/work/my-app", 7);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain(`Your branch ${THEIRS} lacks the latest`);
    // No forced fetch, no reset: the branch is left as it was.
    expect(d.git.map((args) => args[0])).toEqual(["rev-parse", "fetch", "merge-base", "fetch"]);
    expect(d.git.flat().some((arg) => arg.startsWith("+"))).toBe(false);
  });

  it("says so when the head can't be fetched", async () => {
    const d = deps("gitlab", "getPullRequest", [
      HAS_BRANCH(THEIRS),
      ["fetch", "--no-tags", "origin", INTO],
    ]);
    expect(await checkoutPull(d, "/work/my-app", 7)).toEqual({
      ok: false,
      error: "Couldn't fetch the head of #7 from origin.",
    });
  });

  it("opens nothing for a pull request that is no longer open", async () => {
    const d = deps("github", "getClosedPullRequest");
    expect(await checkoutPull(d, "/work/my-app", 8)).toEqual({
      ok: false,
      error: "#8 is merged: nothing to open.",
    });
    expect(d.git).toEqual([]);
  });

  it("says what to run without a sign-in, and never passes on a host's own error", async () => {
    const signedOut = deps("github", "getPullRequest");
    signedOut.forge = vi.fn(async () => {
      throw new ForgeAuthError("Not signed in to github.com: run `gh auth login`.");
    });
    expect(await checkoutPull(signedOut, "/work/my-app", 8)).toEqual({
      ok: false,
      error: "Not signed in to github.com: run `gh auth login`.",
    });

    const broken = deps("github", "getPullRequest");
    broken.forge = vi.fn(async () => {
      throw new Error("token=placeholder");
    });
    expect(await checkoutPull(broken, "/work/my-app", 8)).toEqual({
      ok: false,
      error: "Couldn't read #8 from github.com.",
    });
  });
});
