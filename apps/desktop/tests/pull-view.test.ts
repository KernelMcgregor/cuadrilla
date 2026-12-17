import { ForgeAuthError, type ReviewThread } from "@openfleet/forge";
import { afterEach, describe, expect, it } from "vitest";

import { gitlabBots, type PullDeps } from "../src/main/forge";
import { logTail, placeThreads, PullViewReader, splitDiff, taskBranch } from "../src/main/pullView";
import { type Recorded, recorded, recordedView as view } from "./fixtures/forge";

let used: Recorded | null = null;

afterEach(() => {
  used?.assertAllUsed();
  used = null;
});

/** A reader on the real adapter for the remote, answering from a recorded scenario. */
function reader(kind: "github" | "gitlab", scenario: string): PullViewReader {
  used = recorded(kind, scenario);
  return used.reader;
}

const authors = (thread: ReviewThread) =>
  thread.comments.map((c) => [c.author.login, c.author.isBot]);

describe("splitDiff", () => {
  it("splits a diff into files with numbered lines", () => {
    const files = splitDiff(
      [
        "diff --git a/src/a.ts b/src/a.ts",
        "index 1..2 100644",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -3,3 +3,3 @@ function a() {",
        " one",
        "-two",
        "+deux",
        " three",
        "\\ No newline at end of file",
        "diff --git a/new.txt b/new.txt",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/new.txt",
        "@@ -0,0 +1 @@",
        "+hello",
        "",
      ].join("\n"),
    );
    expect(files.map((f) => [f.path, f.status])).toEqual([
      ["src/a.ts", "modified"],
      ["new.txt", "added"],
    ]);
    expect(files[0].lines).toEqual([
      { kind: "hunk", text: "@@ -3,3 +3,3 @@ function a() {" },
      { kind: "context", text: "one", oldLine: 3, newLine: 3 },
      { kind: "del", text: "two", oldLine: 4 },
      { kind: "add", text: "deux", newLine: 4 },
      { kind: "context", text: "three", oldLine: 5, newLine: 5 },
    ]);
    expect(files[1].lines.at(-1)).toEqual({ kind: "add", text: "hello", newLine: 1 });
  });

  it("reads renames, deletions and binary files", () => {
    const files = splitDiff(
      [
        "diff --git a/old name.ts b/new name.ts",
        "similarity index 100%",
        "rename from old name.ts",
        "rename to new name.ts",
        "diff --git a/gone.ts b/gone.ts",
        "deleted file mode 100644",
        "--- a/gone.ts",
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-bye",
        "diff --git a/logo.png b/logo.png",
        "Binary files a/logo.png and b/logo.png differ",
      ].join("\n"),
    );
    expect(files.map((f) => [f.path, f.oldPath, f.status, f.binary])).toEqual([
      ["new name.ts", "old name.ts", "renamed", false],
      ["gone.ts", undefined, "deleted", false],
      ["logo.png", undefined, "modified", true],
    ]);
  });

  it("gives no files for an empty diff", () => {
    expect(splitDiff("")).toEqual([]);
  });
});

describe("placeThreads", () => {
  const thread = (id: string, position?: ReviewThread["position"]): ReviewThread => ({
    id,
    resolved: false,
    current: true,
    ...(position && { position }),
    comments: [],
  });
  const at = (fields: Partial<NonNullable<ReviewThread["position"]>>) => ({
    path: "src/a.ts",
    baseSha: "0",
    headSha: "1",
    ...fields,
  });
  const files = splitDiff(
    ["diff --git a/src/a.ts b/src/a.ts", "@@ -1,2 +1,2 @@", " keep", "-old", "+new"].join("\n"),
  );

  it("puts a thread on its new line, or on its removed line", () => {
    const placed = placeThreads(files, [
      thread("on-new", at({ newLine: 2 })),
      thread("on-old", at({ oldLine: 2 })),
      thread("on-context", at({ newLine: 1, oldLine: 1 })),
    ]);
    const lines = placed.files[0].lines;
    expect(lines.find((l) => l.kind === "add")?.threads?.map((t) => t.id)).toEqual(["on-new"]);
    expect(lines.find((l) => l.kind === "del")?.threads?.map((t) => t.id)).toEqual(["on-old"]);
    const context = lines.find((l) => l.kind === "context");
    expect(context?.threads?.map((t) => t.id)).toEqual(["on-context"]);
    expect(placed.files[0].threads).toEqual([]);
  });

  it("keeps a thread on a line the diff doesn't show on its file, and sorts out the rest", () => {
    const placed = placeThreads(files, [
      thread("whole-file", at({})),
      thread("far-away", at({ newLine: 90 })),
      thread("general"),
      thread("gone", at({ path: "src/b.ts", newLine: 1 })),
    ]);
    expect(placed.files[0].threads.map((t) => t.id)).toEqual(["whole-file", "far-away"]);
    expect(placed.general.map((t) => t.id)).toEqual(["general"]);
    expect(placed.elsewhere.map((t) => t.id)).toEqual(["gone"]);
  });

  it("leaves the files it was given as they were", () => {
    placeThreads(files, [thread("on-new", at({ newLine: 2 }))]);
    expect(files[0].lines.some((l) => l.threads !== undefined)).toBe(false);
  });
});

describe("logTail", () => {
  it("keeps a short log whole and the end of a long one, from a whole line", () => {
    expect(logTail("short\n", 100)).toBe("short\n");
    const log = `${"a".repeat(50)}\n${"b".repeat(50)}\nFAIL test/login.test.ts\n`;
    const tail = logTail(log, 40);
    expect(tail).toMatch(/^\[The start of the log is cut/);
    expect(tail.endsWith("FAIL test/login.test.ts\n")).toBe(true);
    expect(tail).not.toContain("aaa");
  });
});

describe("PullViewReader on GitHub (recorded responses)", () => {
  it("reads the branch's open pull request, skipping a fork's", async () => {
    const result = await view("github", "openPull");
    expect(result.host).toBe("github.com");
    expect(result.pull).toMatchObject({
      number: 7,
      title: "feat: dark theme",
      state: "open",
      draft: true,
      sourceBranch: "feat/dark-theme",
      targetBranch: "main",
    });
    expect(result.files.map((f) => f.path)).toEqual(["src/theme.ts", "README.md"]);
  });

  it("puts CodeRabbit's thread on its line, recognised as a bot by its account", async () => {
    const result = await view("github", "openPull");
    const line = result.files[0].lines.find((l) => l.threads !== undefined);
    expect(line).toMatchObject({ kind: "add", text: 'themes.push("dark");', newLine: 2 });
    expect(authors(line!.threads![0])).toEqual([
      ["coderabbitai[bot]", true],
      ["dev-two", false],
    ]);
    // A thread on the whole file, and one on a file the diff no longer has.
    expect(result.files[1].threads.map((t) => t.comments[0].body)).toEqual([
      "Mention the theme setting here.",
    ]);
    expect(result.elsewhere.map((t) => [t.position?.path, t.resolved])).toEqual([
      ["src/old-theme.ts", true],
    ]);
    expect(result.unresolved).toBe(2);
  });

  it("reads the checks of the pull request's head", async () => {
    const result = await view("github", "openPull");
    expect(result.checksState).toBe("failed");
    expect(result.checks?.map((c) => [c.id, c.name, c.conclusion ?? c.status])).toEqual([
      ["run:60000001", "test", "failure"],
      ["run:60000002", "lint", "in_progress"],
      ["status:80000001", "ci/legacy", "failure"],
      ["status:80000002", "deploy/preview", "in_progress"],
    ]);
  });

  it("reads a merged pull request when the branch has no open one", async () => {
    const result = await view("github", "mergedPull");
    expect(result.pull).toMatchObject({ number: 9, state: "merged" });
    expect(result.files.map((f) => f.path)).toEqual(["src/login.ts"]);
    expect(result.checksState).toBe("none");
    expect(result.unresolved).toBe(0);
  });

  it("gives no view for a branch with no pull request of its own", async () => {
    expect(await reader("github", "noPull").read("/repos/my-app", "feat/dark-theme")).toEqual({
      ok: true,
      branch: "feat/dark-theme",
      view: null,
    });
  });

  it("reads a failing check's log, and says when a host keeps none", async () => {
    expect(await reader("github", "checkLog").checkLog("/repos/my-app", "run:60000001")).toEqual({
      ok: true,
      log:
        "2026-11-01T08:01:00Z ##[group]Run pnpm test\n" +
        "2026-11-01T08:04:59Z FAIL test/login.test.ts\n",
    });
    const app = reader("github", "checkLogOfAnApp");
    const missing = await app.checkLog("/repos/my-app", "run:60000009");
    expect(missing).toEqual({
      ok: false,
      error: "github does not support logs of check runs outside GitHub Actions, or expired logs",
    });
  });

  it("refuses a check id the adapters never make, without asking the host", async () => {
    const result = await reader("github", "noPull").checkLog("/repos/my-app", "../../user");
    expect(result).toEqual({ ok: false, error: "Not a check: ../../user" });
    used = null; // the host was never asked
  });
});

describe("PullViewReader on GitLab (recorded responses)", () => {
  it("reads the merge request with its threads, a configured bot's included", async () => {
    const result = await view("gitlab", "openPull");
    expect(result.host).toBe("gitlab.com");
    expect(result.pull).toMatchObject({
      number: 7,
      state: "open",
      sourceBranch: "feat/dark-theme",
    });
    expect(result.files.map((f) => [f.path, f.status])).toEqual([
      ["src/theme.ts", "modified"],
      ["src/dark.css", "added"],
      ["src/themes.ts", "renamed"],
      ["assets/logo.png", "modified"],
    ]);
    const line = result.files[0].lines.find((l) => l.threads !== undefined);
    expect(line?.newLine).toBe(2);
    expect(authors(line!.threads![0])).toEqual([
      ["review-bot", true],
      ["dev-two", false],
    ]);
    // The thread from before the rename sits on the renamed file.
    expect(result.files[2].threads.map((t) => t.comments[0].body)).toEqual(["Why rename this?"]);
    expect(result.general.map((t) => t.comments[0].body)).toEqual([
      "Mention the theme setting in the README.",
    ]);
    expect(result.unresolved).toBe(2);
    expect(result.checksState).toBe("failed");
  });

  it("reads a job's log", async () => {
    expect(await reader("gitlab", "checkLog").checkLog("/repos/my-app", "job:9001")).toEqual({
      ok: true,
      log: "$ pnpm test\nFAIL test/login.test.ts\nERROR: Job failed: exit code 1\n",
    });
  });
});

describe("PullViewReader's failures", () => {
  const origin: PullDeps["run"] = async () => "git@github.com:my-org/my-app.git";
  const failing = (forge: PullDeps["forge"], run = origin) =>
    new PullViewReader({ run, forge, now: () => 0 });

  it("says how to sign in, and keeps a host's own error text out", async () => {
    const signIn = failing(async () => {
      throw new ForgeAuthError("No github token for github.com from gh. Sign in: gh auth login");
    });
    expect(await signIn.read("/repos/my-app", "main")).toEqual({
      ok: false,
      error: "No github token for github.com from gh. Sign in: gh auth login",
    });
    const host = failing(async () => {
      throw new Error("401 token=secret");
    });
    expect(await host.read("/repos/my-app", "main")).toEqual({
      ok: false,
      error: "Couldn't read the pull request from github.com.",
    });
  });

  it("says when the repo has no remote to read", async () => {
    const none = failing(
      async () => {
        throw new Error("not asked");
      },
      async () => {
        throw new Error("no such remote");
      },
    );
    expect(await none.read("/repos/my-app", "main")).toEqual({
      ok: false,
      error: "The repo has no origin remote, so it has no pull requests to show.",
    });
  });
});

describe("taskBranch", () => {
  const state = {
    projects: [
      {
        name: "my-app",
        agents: [
          { id: "lead-1", branch: "orch/fix-login-3f2a", parent_id: "orch" },
          { id: "worker-1", branch: null, parent_id: "lead-1" },
          { id: "helper-1", branch: null, parent_id: "worker-1" },
          { id: "loose", branch: null, parent_id: null },
        ],
      },
    ],
  };

  it("finds the branch of the agent's task, up its tree", () => {
    const task = { project: "my-app", branch: "orch/fix-login-3f2a" };
    expect(taskBranch(state, "lead-1")).toEqual(task);
    expect(taskBranch(state, "helper-1")).toEqual(task);
  });

  it("gives null for an agent with no task branch, or none at all", () => {
    expect(taskBranch(state, "loose")).toBeNull();
    expect(taskBranch(state, "nobody")).toBeNull();
    expect(taskBranch(null, "lead-1")).toBeNull();
  });
});

describe("gitlabBots", () => {
  it("knows CodeRabbit, and adds the configured usernames", () => {
    expect(gitlabBots({})).toEqual(["coderabbitai"]);
    expect(gitlabBots({ OPENFLEET_GITLAB_BOTS: " review-bot, ,coderabbitai,lint-bot" })).toEqual([
      "coderabbitai",
      "review-bot",
      "lint-bot",
    ]);
  });
});
