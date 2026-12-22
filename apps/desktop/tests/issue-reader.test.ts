import { ForgeAuthError, type Forge, type Issue } from "@openfleet/forge";
import { describe, expect, it, vi } from "vitest";

import { HOST_SOURCE } from "../src/main/issueSource";
import { type IssueDeps, IssueReader } from "../src/main/issues";
import { fakeLinear, linearIssue } from "./fixtures/linear";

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
    listPlainComments: unused,
    addPullRequestComment: unused,
    rateLimit: () => null,
    ...overrides,
  };
}

function deps(forge: Forge, linear = fakeLinear()): IssueDeps & { clock: { now: number } } {
  const clock = { now: 0 };
  return {
    clock,
    run: vi.fn(async (args: string[]) => {
      if (args.join(" ") !== "remote get-url origin") throw new Error("unexpected git call");
      return "git@github.com:my-org/my-app.git\n";
    }),
    forge: vi.fn(async () => forge),
    linear: vi.fn(async () => linear),
    now: () => clock.now,
  };
}

describe("IssueReader", () => {
  it("gives the open issues with their labels, assignees, milestone and blockers", async () => {
    const forge = fakeForge();
    const result = await new IssueReader(deps(forge)).read("/work/my-app", HOST_SOURCE);
    expect(forge.listIssues).toHaveBeenCalledWith(REPO, { state: "open", limit: 100 });
    expect(result).toEqual({
      ok: true,
      host: "github.com",
      me: "dev-one",
      issues: [
        {
          key: "12",
          title: "Issue 12",
          url: "https://github.com/my-org/my-app/issues/12",
          labels: ["bug"],
          assignees: ["dev-one"],
          milestone: "v1.0",
          blockedBy: [],
        },
        {
          key: "14",
          title: "Issue 14",
          url: "https://github.com/my-org/my-app/issues/14",
          labels: [],
          assignees: [],
          milestone: null,
          blockedBy: ["12"],
        },
      ],
    });
  });

  it("keeps an issue whose blockers can't be read, and goes on without the user", async () => {
    const forge = fakeForge({
      listBlockers: vi.fn(async () => Promise.reject(new Error("boom"))),
      currentUser: vi.fn(async () => Promise.reject(new Error("boom"))),
    });
    const result = await new IssueReader(deps(forge)).read("/work/my-app", HOST_SOURCE);
    expect(result.ok && result.me).toBeNull();
    expect(result.ok && result.issues.map((i) => [i.key, i.blockedBy])).toEqual([
      ["12", null],
      ["14", null],
    ]);
  });

  it("reads again only after a minute", async () => {
    const forge = fakeForge();
    const d = deps(forge);
    const reader = new IssueReader(d);
    await reader.read("/work/my-app", HOST_SOURCE);
    d.clock.now = 59_000;
    await reader.read("/work/my-app", HOST_SOURCE);
    expect(forge.listIssues).toHaveBeenCalledTimes(1);
    d.clock.now = 61_000;
    await reader.read("/work/my-app", HOST_SOURCE);
    expect(forge.listIssues).toHaveBeenCalledTimes(2);
  });

  it("says when there is no origin remote", async () => {
    const d = deps(fakeForge());
    d.run = vi.fn(async () => Promise.reject(new Error("git remote failed")));
    expect(await new IssueReader(d).read("/work/my-app", HOST_SOURCE)).toEqual({
      ok: false,
      error: "The repo has no origin remote, so it has no issues to show.",
    });
  });

  it("passes on the sign-in error, but never a host's own error text", async () => {
    const signIn = fakeForge({
      listIssues: vi.fn(async () => Promise.reject(new ForgeAuthError("Run gh auth login."))),
    });
    expect(await new IssueReader(deps(signIn)).read("/work/my-app", HOST_SOURCE)).toEqual({
      ok: false,
      error: "Run gh auth login.",
    });
    const failing = fakeForge({
      listIssues: vi.fn(async () => Promise.reject(new Error("500 token=placeholder"))),
    });
    expect(await new IssueReader(deps(failing)).read("/work/my-app", HOST_SOURCE)).toEqual({
      ok: false,
      error: "Couldn't read the issues from github.com.",
    });
  });
});

describe("IssueReader with a Linear team", () => {
  const ENG = { kind: "linear", team: "ENG" } as const;

  it("gives the team's open issues by identifier, and never asks git or the host", async () => {
    const linear = fakeLinear();
    const d = deps(fakeForge(), linear);
    const result = await new IssueReader(d).read("/work/my-app", ENG);
    expect(linear.listIssues).toHaveBeenCalledWith("ENG", { state: "open", limit: 100 });
    expect(result).toEqual({
      ok: true,
      host: "linear.app",
      me: "dev-one",
      issues: [
        {
          key: "ENG-12",
          title: "Issue ENG-12",
          url: "https://linear.app/my-team/issue/ENG-12",
          labels: ["bug"],
          assignees: ["dev-one"],
          milestone: "v1.0",
          blockedBy: [],
        },
        expect.objectContaining({ key: "ENG-14", blockedBy: ["ENG-12"] }),
      ],
    });
    expect(d.run).not.toHaveBeenCalled();
    expect(d.forge).not.toHaveBeenCalled();
  });

  it("keeps the repo's host and the team apart in the cache", async () => {
    const forge = fakeForge();
    const linear = fakeLinear();
    const reader = new IssueReader(deps(forge, linear));
    await reader.read("/work/my-app", HOST_SOURCE);
    const fromLinear = await reader.read("/work/my-app", ENG);
    expect(fromLinear.ok && fromLinear.host).toBe("linear.app");
    expect(forge.listIssues).toHaveBeenCalledTimes(1);
    expect(linear.listIssues).toHaveBeenCalledTimes(1);
  });

  it("keeps an issue whose blockers can't be read", async () => {
    const linear = fakeLinear({
      listIssues: vi.fn(async () => [linearIssue("ENG-12")]),
      listBlockers: vi.fn(async () => Promise.reject(new Error("boom"))),
      currentUser: vi.fn(async () => Promise.reject(new Error("boom"))),
    });
    const result = await new IssueReader(deps(fakeForge(), linear)).read("/work/my-app", ENG);
    expect(result.ok && result.me).toBeNull();
    expect(result.ok && result.issues.map((i) => [i.key, i.blockedBy])).toEqual([["ENG-12", null]]);
  });

  it("asks for a key when there is none, and never passes on Linear's own error text", async () => {
    const noKey = deps(fakeForge());
    noKey.linear = vi.fn(async () => Promise.reject(new ForgeAuthError("Set LINEAR_API_KEY.")));
    expect(await new IssueReader(noKey).read("/work/my-app", ENG)).toEqual({
      ok: false,
      error: "Set LINEAR_API_KEY.",
    });
    const failing = fakeLinear({
      listIssues: vi.fn(async () => Promise.reject(new Error("Linear ListIssues: lin_api_x"))),
    });
    expect(await new IssueReader(deps(fakeForge(), failing)).read("/work/my-app", ENG)).toEqual({
      ok: false,
      error: "Couldn't read team ENG's issues from Linear.",
    });
  });
});
