import { ForgeAuthError, type Forge, type Issue } from "@openfleet/forge";
import { describe, expect, it, vi } from "vitest";

import type { PullDeps } from "../src/main/forge";
import { IssueReader } from "../src/main/issues";

const REPO = { owner: "my-org", name: "my-app" };

function issue(number: number, fields: Partial<Issue> = {}): Issue {
  const user = { login: "dev-two", isBot: false };
  return {
    number,
    title: `Issue ${number}`,
    body: "Untrusted text.",
    state: "open",
    author: user,
    labels: [],
    assignees: [],
    milestone: null,
    createdAt: "2026-01-01T12:00:00Z",
    updatedAt: "2026-01-01T12:00:00Z",
    url: `https://github.com/my-org/my-app/issues/${number}`,
    ...fields,
  };
}

function fakeForge(overrides: Partial<Forge> = {}): Forge {
  const unused = () => Promise.reject(new Error("not used"));
  return {
    kind: "github",
    listIssues: vi.fn(async () => [
      issue(12, {
        labels: [{ name: "bug", color: "d73a4a" }],
        assignees: [{ login: "dev-one", isBot: false }],
        milestone: "v1.0",
      }),
      issue(14),
    ]),
    listBlockers: vi.fn(async (_repo, number: number) => (number === 14 ? [12] : [])),
    currentUser: vi.fn(async () => ({ login: "dev-one", isBot: false })),
    getIssue: unused,
    createIssue: unused,
    listIssueComments: unused,
    addIssueComment: unused,
    setIssueLabels: unused,
    setIssueAssignees: unused,
    listPullRequests: unused,
    getPullRequest: unused,
    getPullRequestDiff: unused,
    createPullRequest: unused,
    requestReview: unused,
    submitReview: unused,
    listReviewThreads: unused,
    replyToThread: unused,
    resolveThread: unused,
    listChecks: unused,
    getCheckLog: unused,
    ...overrides,
  };
}

function deps(forge: Forge): PullDeps & { clock: { now: number } } {
  const clock = { now: 0 };
  return {
    clock,
    run: vi.fn(async (args: string[]) => {
      if (args.join(" ") !== "remote get-url origin") throw new Error("unexpected git call");
      return "git@github.com:my-org/my-app.git\n";
    }),
    forge: vi.fn(async () => forge),
    now: () => clock.now,
  };
}

describe("IssueReader", () => {
  it("gives the open issues with their labels, assignees, milestone and blockers", async () => {
    const forge = fakeForge();
    const result = await new IssueReader(deps(forge)).read("/work/my-app");
    expect(forge.listIssues).toHaveBeenCalledWith(REPO, { state: "open", limit: 100 });
    expect(result).toEqual({
      ok: true,
      host: "github.com",
      me: "dev-one",
      issues: [
        {
          number: 12,
          title: "Issue 12",
          url: "https://github.com/my-org/my-app/issues/12",
          labels: ["bug"],
          assignees: ["dev-one"],
          milestone: "v1.0",
          blockedBy: [],
        },
        {
          number: 14,
          title: "Issue 14",
          url: "https://github.com/my-org/my-app/issues/14",
          labels: [],
          assignees: [],
          milestone: null,
          blockedBy: [12],
        },
      ],
    });
  });

  it("keeps an issue whose blockers can't be read, and goes on without the user", async () => {
    const forge = fakeForge({
      listBlockers: vi.fn(async () => Promise.reject(new Error("boom"))),
      currentUser: vi.fn(async () => Promise.reject(new Error("boom"))),
    });
    const result = await new IssueReader(deps(forge)).read("/work/my-app");
    expect(result.ok && result.me).toBeNull();
    expect(result.ok && result.issues.map((i) => [i.number, i.blockedBy])).toEqual([
      [12, null],
      [14, null],
    ]);
  });

  it("reads again only after a minute", async () => {
    const forge = fakeForge();
    const d = deps(forge);
    const reader = new IssueReader(d);
    await reader.read("/work/my-app");
    d.clock.now = 59_000;
    await reader.read("/work/my-app");
    expect(forge.listIssues).toHaveBeenCalledTimes(1);
    d.clock.now = 61_000;
    await reader.read("/work/my-app");
    expect(forge.listIssues).toHaveBeenCalledTimes(2);
  });

  it("says when there is no origin remote", async () => {
    const d = deps(fakeForge());
    d.run = vi.fn(async () => Promise.reject(new Error("git remote failed")));
    expect(await new IssueReader(d).read("/work/my-app")).toEqual({
      ok: false,
      error: "The repo has no origin remote, so it has no issues to show.",
    });
  });

  it("passes on the sign-in error, but never a host's own error text", async () => {
    const signIn = fakeForge({
      listIssues: vi.fn(async () => Promise.reject(new ForgeAuthError("Run gh auth login."))),
    });
    expect(await new IssueReader(deps(signIn)).read("/work/my-app")).toEqual({
      ok: false,
      error: "Run gh auth login.",
    });
    const failing = fakeForge({
      listIssues: vi.fn(async () => Promise.reject(new Error("500 token=placeholder"))),
    });
    expect(await new IssueReader(deps(failing)).read("/work/my-app")).toEqual({
      ok: false,
      error: "Couldn't read the issues from github.com.",
    });
  });
});
