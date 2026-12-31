import { type Forge, ForgeAuthError, type NewPullRequest } from "@openfleet/forge";
import { describe, expect, it, vi } from "vitest";

import { openBranchPull } from "../src/main/branchPull";
import type { GitRunner } from "../src/main/git";

/** A repository on `branch`, which tracks `upstream` on GitHub. */
const git =
  (branch: string, upstream: string | null): GitRunner =>
  async (args) => {
    if (args[0] === "status")
      return [
        "# branch.oid 0123456789",
        `# branch.head ${branch}`,
        ...(upstream === null ? [] : [`# branch.upstream ${upstream}`, "# branch.ab +0 -0"]),
        "",
      ].join("\0");
    if (args[0] === "remote") return args[1] === "get-url" ? "git@github.com:my-org/my-app.git\n" : "origin\n";
    return "";
  };
const PULL = { base: "main", title: "Fix the banner", body: "It wraps." };

describe("openBranchPull", () => {
  it("opens one of the pushed branch into the base, on its host", async () => {
    const create = vi.fn(async (_repo: unknown, _pull: NewPullRequest) => ({ number: 12, url: "https://example.com/12" }));
    const forge = vi.fn(async () => ({ createPullRequest: create }) as unknown as Forge);
    expect(await openBranchPull({ run: git("release", "origin/release"), forge }, "/repo", PULL)).toEqual({
      ok: true,
      number: 12,
      url: "https://example.com/12",
    });
    expect(forge).toHaveBeenCalledWith("github", "github.com");
    expect(create.mock.calls[0][1]).toEqual({
      title: "Fix the banner",
      body: "It wraps.",
      sourceBranch: "release",
      targetBranch: "main",
    });
  });

  it("asks no host for a branch that isn't on origin, nor into itself", async () => {
    const forge = vi.fn();
    const open = (branch: string, upstream: string | null) =>
      openBranchPull({ run: git(branch, upstream), forge }, "/repo", PULL);
    expect(await open("release", null)).toMatchObject({ ok: false });
    expect(await open("main", "origin/main")).toEqual({
      ok: false,
      error: "main can't have a pull request into itself.",
    });
    expect(forge).not.toHaveBeenCalled();
  });

  it("says how to sign in, and never repeats what a host answered", async () => {
    const open = (error: Error) =>
      openBranchPull(
        { run: git("release", "origin/release"), forge: async () => Promise.reject(error) },
        "/repo",
        PULL,
      );
    expect(await open(new ForgeAuthError("Run gh auth login."))).toEqual({ ok: false, error: "Run gh auth login." });
    expect(await open(new Error("secret"))).toEqual({
      ok: false,
      error:
        "github.com refused a pull request of release into main: there may be one already, or nothing to merge.",
    });
  });
});
