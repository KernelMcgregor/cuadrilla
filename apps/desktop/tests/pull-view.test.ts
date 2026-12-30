import {
  type Forge,
  ForgeAuthError,
  ForgeMergeError,
  ForgeRateLimitError,
  type ReviewThread,
} from "@openfleet/forge";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { gitlabBots, type PullDeps } from "../src/main/forge";
import { splitDiff } from "../src/main/diff";
import {
  closedBy,
  logTail,
  placeThreads,
  PullViewReader,
  replaceLines,
  taskBranch,
  taskWorktree,
} from "../src/main/pullView";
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

  it("reads the comments outside the threads, which leave nothing to resolve", async () => {
    const result = await view("github", "openPull");
    expect(result.commentsRead).toBe(true);
    expect(result.general.map((t) => [t.id, t.plain, authors(t)[0][0]])).toEqual([
      ["comment:501", true, "coderabbitai[bot]"],
      ["review:601", true, "coderabbitai[bot]"],
      ["comment:502", true, "visitor"],
    ]);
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
    // Its plain note first, then the general discussion, which can be resolved.
    expect(result.general.map((t) => [t.comments[0].body, t.plain ?? false])).toEqual([
      ["Looks good overall.", true],
      ["Mention the theme setting in the README.", false],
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

describe("PullViewReader's replies", () => {
  const pr = { number: 7, state: "open", fromFork: false, sourceBranch: "feat/a" };
  const some = (id: string) => ({ id, resolved: false, current: true, comments: [] });
  const fake = (pulls: unknown[] = [pr]) => ({
    listPullRequests: vi.fn(async () => pulls),
    listReviewThreads: vi.fn(async () => [some("T1")]),
    listPlainComments: vi.fn(async () => [{ ...some("comment:5"), plain: true }]),
    replyToThread: vi.fn(async () => ({})),
    addPullRequestComment: vi.fn(async () => ({})),
    resolveThread: vi.fn(async () => {}),
  });
  const on = (forge: object) =>
    new PullViewReader({
      run: async () => "git@github.com:my-org/my-app.git",
      forge: async () => forge as Forge,
      now: () => 0,
    });
  const REPO = { owner: "my-org", name: "my-app" };
  const GONE = {
    ok: false,
    error: "The comment is no longer on this pull request. Refresh and try again.",
  };

  it("answers a thread on it, and a plain comment with a new one", async () => {
    const forge = fake();
    expect(await on(forge).reply("/r", "feat/a", "T1", " Done. ")).toEqual({ ok: true });
    expect(forge.replyToThread).toHaveBeenCalledWith(REPO, 7, "T1", "Done.");
    expect(await on(forge).reply("/r", "feat/a", "comment:5", "Yes.")).toEqual({ ok: true });
    expect(forge.addPullRequestComment).toHaveBeenCalledWith(REPO, 7, "Yes.");
  });

  it("resolves a thread", async () => {
    const forge = fake();
    expect(await on(forge).resolve("/r", "feat/a", "T1")).toEqual({ ok: true });
    expect(forge.resolveThread).toHaveBeenCalledWith(REPO, 7, "T1");
  });

  it("posts nothing to a thread that isn't on the branch's own pull request", async () => {
    const forge = fake();
    expect(await on(forge).reply("/r", "feat/a", "T9", "Done.")).toEqual(GONE);
    expect(await on(forge).resolve("/r", "feat/a", "comment:5")).toEqual(GONE);
    const fork = fake([{ ...pr, fromFork: true }]);
    expect(await on(fork).reply("/r", "feat/a", "T1", "Done.")).toEqual(GONE);
    expect(await on(fork).resolve("/r", "feat/a", "T1")).toEqual(GONE);
    for (const post of [forge.replyToThread, forge.addPullRequestComment, fork.replyToThread]) {
      expect(post).not.toHaveBeenCalled();
    }
    expect(forge.resolveThread).not.toHaveBeenCalled();
  });

  it("refuses an empty or endless reply, and says when the rate limit is reached", async () => {
    const forge = fake();
    expect((await on(forge).reply("/r", "feat/a", "T1", "  \n")).ok).toBe(false);
    expect((await on(forge).reply("/r", "feat/a", "T1", "x".repeat(70_000))).ok).toBe(false);
    expect(forge.listPullRequests).not.toHaveBeenCalled();
    forge.replyToThread.mockRejectedValueOnce(new Error("403 token=secret"));
    expect(await on(forge).reply("/r", "feat/a", "T1", "Done.")).toEqual({
      ok: false,
      error: "Couldn't post the reply to github.com.",
    });
    forge.replyToThread.mockRejectedValueOnce(new ForgeRateLimitError("github", 0));
    expect(await on(forge).reply("/r", "feat/a", "T1", "Done.")).toEqual({
      ok: false,
      error: "GitHub's rate limit is reached until 1970-01-01 00:00 UTC.",
    });
  });
});

describe("closedBy", () => {
  it("finds the issues a text closes, by the hosts' words and Linear's", () => {
    expect(closedBy("Closes #64, OT-42.\nfixes: #7 and resolved ot-9")).toEqual([
      "#64",
      "OT-42",
      "#7",
      "OT-9",
    ]);
    expect(closedBy("Closes #64. Closes #64")).toEqual(["#64"]);
    expect(closedBy("See #12, UTF-8 and disclose #3")).toEqual([]);
  });
});

describe("PullViewReader's merge", () => {
  const SEEN = "a".repeat(40);
  const pr = { number: 7, state: "open", fromFork: false, sourceBranch: "feat/a", headSha: SEEN };
  const merging = (pulls: unknown[], merge = vi.fn(async () => {})) => {
    const ready = vi.fn(async () => {});
    const forge = {
      ...{ listPullRequests: async () => pulls, mergePullRequest: merge, markPullRequestReady: ready },
    };
    const reader = new PullViewReader({
      run: async () => "git@github.com:my-org/my-app.git",
      forge: async () => forge as unknown as Forge,
      now: () => 0,
    });
    return { merge, ready, run: (sha = SEEN) => reader.merge("/r", "feat/a", sha) };
  };

  it("merges the branch's open pull request at the head you saw", async () => {
    const { merge, run } = merging([pr]);
    expect(await run()).toEqual({ ok: true });
    expect(merge).toHaveBeenCalledWith({ owner: "my-org", name: "my-app" }, 7, SEEN);
  });

  it("marks a draft ready first, and only a draft", async () => {
    const draft = merging([{ ...pr, draft: true }]);
    expect(await draft.run()).toEqual({ ok: true });
    expect(draft.ready).toHaveBeenCalledWith({ owner: "my-org", name: "my-app" }, 7);
    expect(draft.ready.mock.invocationCallOrder[0]).toBeLessThan(draft.merge.mock.invocationCallOrder[0]);
    const open = merging([pr]);
    await open.run();
    expect(open.ready).not.toHaveBeenCalled();
    const refused = vi.fn().mockRejectedValue(new ForgeMergeError("refused"));
    expect(await merging([{ ...pr, draft: true }], refused).run()).toMatchObject({
      error: expect.stringMatching(/^The host refused.+It is no longer a draft\.$/),
    });
  });

  it("refuses commits you have not seen, and one that is closed or a fork's", async () => {
    const moved = merging([{ ...pr, headSha: "b".repeat(40) }]);
    expect(await moved.run()).toMatchObject({ ok: false, error: expect.stringMatching(/haven't seen/) });
    const closed = merging([{ ...pr, state: "closed" }]);
    expect(await closed.run()).toMatchObject({ ok: false, error: expect.stringMatching(/not open/) });
    const fork = merging([{ ...pr, fromFork: true }]);
    expect((await fork.run()).ok).toBe(false);
    expect((await merging([pr]).run("--force")).ok).toBe(false);
    for (const { merge } of [moved, closed, fork]) expect(merge).not.toHaveBeenCalled();
  });

  it("passes on why the host refused, and none of its own words", async () => {
    const refused = vi.fn().mockRejectedValue(new ForgeMergeError("refused"));
    expect(await merging([pr], refused).run()).toMatchObject({
      error: expect.stringMatching(/^The host refused the merge/),
    });
    const broken = vi.fn().mockRejectedValue(new Error("500 token=secret"));
    expect(await merging([pr], broken).run()).toEqual({
      ok: false,
      error: "Couldn't merge the pull request on github.com.",
    });
  });
});

describe("PullViewReader's Apply suggestion", () => {
  const HEAD = "a1b2c3d4e5f6";
  const HEAD_TEXT = "one\ntwo\nthree\nfour\n";
  const pr = { number: 7, state: "open", fromFork: false, sourceBranch: "feat/a", headSha: HEAD };
  const thread = (fields: Partial<ReviewThread> = {}, body = "Better:\n```suggestion\nTWO\n```") =>
    ({
      id: "T1",
      resolved: false,
      current: true,
      position: { path: "src/a.ts", newLine: 2, baseSha: "0", headSha: HEAD },
      comments: [{ id: "C1", body }],
      ...fields,
    }) as ReviewThread;
  let worktree = "";
  const file = () => readFileSync(join(worktree, "src/a.ts"), "utf8");
  const apply = (
    threads: ReviewThread[],
    { busy = [] as string[], head = HEAD_TEXT as string | null, index = 0 } = {},
  ) => {
    const run = vi.fn(async (args: string[]) => {
      if (args[0] === "remote") return "git@github.com:my-org/my-app.git";
      if (head === null) throw new Error("git show failed");
      return head;
    });
    const forge = {
      listPullRequests: vi.fn(async () => [pr]),
      listReviewThreads: vi.fn(async () => threads),
    };
    const reader = new PullViewReader({ run, forge: async () => forge as never, now: () => 0 });
    return {
      run,
      result: reader.applySuggestion("/r", { branch: "feat/a", worktree, busy }, "T1", "C1", index),
    };
  };

  afterEach(() => rmSync(worktree, { recursive: true, force: true }));
  const make = (text: string) => {
    worktree = realpathSync(mkdtempSync(join(tmpdir(), "apply-")));
    mkdirSync(join(worktree, "src"));
    writeFileSync(join(worktree, "src/a.ts"), text);
  };

  it("replaces the lines the thread is on, leaving the change uncommitted", async () => {
    make(HEAD_TEXT);
    const { run, result } = apply([thread()]);
    expect(await result).toEqual({ ok: true });
    expect(file()).toBe("one\nTWO\nthree\nfour\n");
    expect(run).toHaveBeenCalledWith(["show", `${HEAD}:src/a.ts`], worktree);
    expect(run.mock.calls.map(([args]) => args[0])).toEqual(["remote", "show"]);
  });

  it("replaces a range, or removes it, in the file's own line endings", async () => {
    make("one\r\ntwo\r\nthree\r\nfour");
    const range = thread({
      position: { path: "src/a.ts", startLine: 2, newLine: 3, baseSha: "0", headSha: HEAD },
    }, "```suggestion\n2\n2.5\n3\n```");
    expect(await apply([range]).result).toEqual({ ok: true });
    expect(file()).toBe("one\r\n2\r\n2.5\r\n3\r\nfour");
    make("one\ntwo\nthree\nfour");
    const last = thread({
      position: { path: "src/a.ts", newLine: 4, baseSha: "0", headSha: HEAD },
    }, "```suggestion\n```");
    expect(await apply([last], { head: "one\ntwo\nthree\nfour" }).result).toEqual({ ok: true });
    expect(file()).toBe("one\ntwo\nthree\n");
  });

  it("takes GitLab's range around the line, and the block it is asked for", async () => {
    make(HEAD_TEXT);
    const body = "```suggestion\nx\n```\nor\n```suggestion:-1+1\nall\n```";
    expect(await apply([thread({}, body)], { index: 1 }).result).toEqual({ ok: true });
    expect(file()).toBe("all\nfour\n");
  });

  it("refuses lines changed since the head, and a moved file", async () => {
    make("one\ntwo, edited\nthree\nfour\n");
    expect(await apply([thread()]).result).toEqual({
      ok: false,
      error: "Those lines of src/a.ts changed since the pull request's head. Nothing was changed.",
    });
    expect(file()).toBe("one\ntwo, edited\nthree\nfour\n");
    renameSync(join(worktree, "src/a.ts"), join(worktree, "src/b.ts"));
    expect(await apply([thread()]).result).toEqual({
      ok: false,
      error: "src/a.ts is no longer there. Nothing was changed.",
    });
  });

  it("refuses while an agent works in the worktree, before asking the host", async () => {
    make(HEAD_TEXT);
    const { run, result } = apply([thread()], { busy: ["lead"] });
    expect(await result).toEqual({
      ok: false,
      error: "lead is working in the task's worktree. Apply it once the turn ends.",
    });
    expect(run).not.toHaveBeenCalled();
    expect(file()).toBe(HEAD_TEXT);
  });

  it("refuses an outdated thread, removed lines, a missing head or comment", async () => {
    make(HEAD_TEXT);
    const refused = async (threads: ReviewThread[], options = {}) => {
      const { result } = apply(threads, options);
      const answer = await result;
      expect(answer.ok).toBe(false);
      return answer.ok ? "" : answer.error;
    };
    expect(await refused([thread({ current: false })])).toContain("earlier version");
    const removed = thread({
      position: { path: "src/a.ts", oldLine: 2, baseSha: "0", headSha: HEAD },
    });
    expect(await refused([removed])).toContain("removed lines");
    expect(await refused([thread()], { head: null })).toContain("Fetch it");
    expect(await refused([thread()], { index: 1 })).toContain("no longer on this pull request");
    expect(await refused([])).toContain("no longer on this pull request");
    const outside = thread({
      position: { path: "../a.ts", newLine: 2, baseSha: "0", headSha: HEAD },
    });
    expect(await refused([outside])).toContain("Nothing was changed.");
    expect(file()).toBe(HEAD_TEXT);
  });
});

describe("replaceLines", () => {
  it("refuses a range beyond the file", () => {
    expect(replaceLines("a\n", "a\n", { first: 3, last: 3 }, "x")).toBeNull();
    expect(replaceLines("a\n", "a\n", { first: 0, last: 1 }, "x")).toBeNull();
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

  it("finds the branch the workers of a chat share, not one of a lead below it", () => {
    const agents = [
      { id: "chat-1", role: "lead", branch: null, parent_id: null },
      { id: "sub-1", role: "lead", branch: "orch/sub-1", parent_id: "chat-1" },
      { id: "worker-1", role: "worker", branch: null, parent_id: "chat-1" },
      { id: "worker-2", role: "worker", branch: null, parent_id: "chat-1" },
    ];
    const chat = { projects: [{ name: "my-app", agents }] };
    expect(taskBranch(chat, "chat-1")).toBeNull();
    agents[2].branch = "orch/worker-1";
    const shared = { project: "my-app", branch: "orch/worker-1" };
    expect(taskBranch(chat, "chat-1")).toEqual(shared);
    // It works in the first one's worktree.
    expect(taskBranch(chat, "worker-2")).toEqual(shared);
  });

  it("gives null for an agent with no task branch, or none at all", () => {
    expect(taskBranch(state, "loose")).toBeNull();
    expect(taskBranch(state, "nobody")).toBeNull();
    expect(taskBranch(null, "lead-1")).toBeNull();
  });
});

describe("taskWorktree", () => {
  const agents = [
    { id: "lead-1", name: "lead", branch: "orch/fix-login-3f2a", cwd: "/w/fix", status: "done" },
    { id: "w-1", name: "worker", parent_id: "lead-1", cwd: "/w/fix", status: "waiting" },
    { id: "other", name: "other", branch: "orch/other", cwd: "/w/other", status: "running" },
  ];
  const state = () => ({ projects: [{ name: "my-app", agents: structuredClone(agents) }] });

  it("gives the task's worktree and who is at work in it", () => {
    expect(taskWorktree(state(), "w-1")).toEqual({
      project: "my-app",
      branch: "orch/fix-login-3f2a",
      worktree: "/w/fix",
      busy: [],
    });
    const busy = state();
    busy.projects[0].agents[1].status = "running";
    Object.assign(busy.projects[0].agents[0], { queued_runs: 1 });
    expect(taskWorktree(busy, "lead-1")?.busy).toEqual(["The lead", "worker"]);
  });

  it("gives a repository of the workspace, named or the first the chat changed", () => {
    const repo = (name: string, changed: boolean) => ({ name, changed, branch: "orch/chat", base: "main" });
    const repos = [repo("backend", false), repo("frontend", true)];
    const chat = { id: "chat", name: "lead", role: "lead", branch: "", cwd: "/w/chat", repos };
    const worker = { id: "w", name: "web", parent_id: "chat", branch: null, cwd: "/w/chat", status: "running" };
    const several = { projects: [{ name: "my-app", agents: [chat, worker] }] };
    const front = { project: "my-app", branch: "orch/chat", repo: "frontend" };
    expect(taskBranch(several, "w")).toEqual(front);
    expect(taskBranch(several, "chat", "backend")).toEqual({ ...front, repo: "backend" });
    expect(taskBranch(several, "chat", "../other")).toBeNull();
    expect(taskWorktree(several, "chat")).toEqual({
      ...front,
      worktree: "/w/chat/frontend",
      busy: ["web"],
    });
    // A repository named in a folder that is one.
    expect(taskBranch(state(), "lead-1", "frontend")).toBeNull();
  });

  it("gives null without a task branch or its worktree", () => {
    expect(taskWorktree(state(), "nobody")).toBeNull();
    const none = state();
    none.projects[0].agents[0].cwd = "";
    expect(taskWorktree(none, "lead-1")).toBeNull();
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
