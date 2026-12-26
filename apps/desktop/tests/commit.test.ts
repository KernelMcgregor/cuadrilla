import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseLines, parseNames, readCommit, readCommitDiff } from "../src/main/commit";
import { SIZE_LIMIT } from "../src/main/fileDiff";
import type { GitRunner } from "../src/main/git";
import { GIT_ENV } from "./fixtures/repo";

const runGit: GitRunner = async (args, cwd) =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8", stdio: "pipe" });

let root: string;
let repo: string;
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repo, env: GIT_ENV, encoding: "utf8", stdio: "pipe" }).trim();
const write = (file: string, text: string) => writeFileSync(join(repo, file), text);
const commit = (message: string) => {
  git("add", "-A");
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};
const at: Record<string, string> = {};
const LONG = Array.from({ length: 20 }, (_, i) => `line ${i}\n`).join("");

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "commit-"));
  repo = join(root, "my-app");
  mkdirSync(join(repo, "src"), { recursive: true });
  git("init", "-q", "-b", "main");
  write("src/a.ts", LONG);
  write("old name.txt", "x\n");
  at.first = commit("First");
  write("src/a.ts", `${LONG}more\n`);
  git("mv", "src/a.ts", "src/b.ts");
  rmSync(join(repo, "old name.txt"));
  write("né w.txt", "new\n");
  write("logo.png", "\0\0");
  write("big.txt", "x".repeat(SIZE_LIMIT + 1));
  at.second = commit("Second\n\nWith a body,\nof two lines.");
  git("switch", "-q", "-c", "topic", at.first);
  write("topic.txt", "t\n");
  at.topic = commit("Topic");
  git("switch", "-q", "main");
  git("merge", "-q", "--no-ff", "-m", "Merge topic", "topic");
  at.merge = git("rev-parse", "HEAD");
}, 60_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

const read = (hash: string) => readCommit(runGit, repo, hash);
const diff = (hash: string, path: string) => readCommitDiff(runGit, repo, hash, path);

describe("readCommit", () => {
  it("gives the whole message and each file with its lines", async () => {
    const details = await read(at.second);
    expect(details).toMatchObject({
      hash: at.second,
      parent: at.first,
      message: "Second\n\nWith a body,\nof two lines.",
    });
    expect(Object.fromEntries(details!.files.map(({ path, ...file }) => [path, file]))).toEqual({
      "src/b.ts": { from: "src/a.ts", kind: "renamed", added: 1, removed: 0 },
      "old name.txt": { from: null, kind: "deleted", added: 0, removed: 1 },
      "né w.txt": { from: null, kind: "added", added: 1, removed: 0 },
      "logo.png": { from: null, kind: "added", added: null, removed: null },
      "big.txt": { from: null, kind: "added", added: 1, removed: 0 },
    });
  });

  it("compares the first commit with nothing, and a merge with its first parent", async () => {
    const first = await read(at.first);
    expect(first?.parent).toBeNull();
    expect(first?.files.map(({ path, kind }) => [path, kind])).toEqual([
      ["old name.txt", "added"],
      ["src/a.ts", "added"],
    ]);
    const merge = await read(at.merge);
    expect(merge?.parent).toBe(at.second);
    expect(merge?.files.map(({ path }) => path)).toEqual(["topic.txt"]);
  });

  it("gives the same paths from a folder inside the repository", async () => {
    const inside = await readCommit(runGit, join(repo, "src"), at.merge);
    expect(inside?.files.map(({ path }) => path)).toEqual(["topic.txt"]);
  });

  it("takes only a commit's full hash", async () => {
    const run: GitRunner = () => Promise.reject(new Error("git ran"));
    for (const name of ["HEAD", "main", at.first.slice(0, 7), "--output=/tmp/x", `${at.first}:src`])
      expect(await readCommit(run, repo, name)).toBeNull();
    expect(await read("0".repeat(40))).toBeNull();
  });
});

describe("readCommitDiff", () => {
  it("gives a file before and after, a renamed one under its old name", async () => {
    expect(await diff(at.second, "src/b.ts")).toEqual({
      kind: "text",
      before: LONG,
      after: `${LONG}more\n`,
    });
    expect(await diff(at.second, "old name.txt")).toEqual({ kind: "text", before: "x\n", after: "" });
    expect(await diff(at.first, "src/a.ts")).toEqual({ kind: "text", before: "", after: LONG });
    expect(await diff(at.merge, "topic.txt")).toEqual({ kind: "text", before: "", after: "t\n" });
  });

  it("says what it doesn't draw", async () => {
    expect(await diff(at.second, "logo.png")).toEqual({ kind: "binary" });
    expect(await diff(at.second, "big.txt")).toEqual({ kind: "large" });
  });

  it("reads only a file that commit changed", async () => {
    expect(await diff(at.merge, "src/b.ts")).toEqual({ kind: "gone" });
    expect(await diff(at.merge, "../secret")).toEqual({ kind: "gone" });
    expect((await diff("HEAD", "topic.txt")).kind).toBe("failed");
  });
});

describe("git's lists", () => {
  it("are read by their zeros", () => {
    expect(parseNames("M\0a b\0R100\0old\0new\0T\0link\0")).toEqual([
      { path: "a b", from: null, kind: "modified" },
      { path: "new", from: "old", kind: "renamed" },
      { path: "link", from: null, kind: "modified" },
    ]);
    expect(parseNames("")).toEqual([]);
    expect([...parseLines("1\t2\ta b\x000\t0\t\0old\0new\0-\t-\tlogo\0")]).toEqual([
      ["a b", [1, 2]],
      ["new", [0, 0]],
      ["logo", [null, null]],
    ]);
  });
});
