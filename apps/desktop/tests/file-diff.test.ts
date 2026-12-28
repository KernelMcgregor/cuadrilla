import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readFileDiff, type Side, SIZE_LIMIT } from "../src/main/fileDiff";
import type { GitRunner } from "../src/main/git";
import { GIT_ENV } from "./fixtures/repo";

const runGit: GitRunner = async (args, cwd) =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8", stdio: "pipe" });

let root: string;
let repo: string;
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repo, env: GIT_ENV, encoding: "utf8", stdio: "pipe" });
const write = (file: string, text: string) => writeFileSync(join(repo, file), text);
const diff = (path: string, side: Side) => readFileDiff(runGit, repo, path, side);
const text = (before: string, after: string) =>
  expect.objectContaining({ kind: "text", before, after });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "file-diff-"));
  repo = join(root, "my-app");
  mkdirSync(join(repo, "src"), { recursive: true });
  git("init", "-q", "-b", "main");
  write("src/a.ts", "one\n");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("readFileDiff", () => {
  it("compares what is staged with the last commit, and the rest with what is staged", async () => {
    write("src/a.ts", "two\n");
    expect(await diff("src/a.ts", "unstaged")).toEqual(text("one\n", "two\n"));
    git("add", "-A");
    write("src/a.ts", "three\n");
    expect(await diff("src/a.ts", "staged")).toEqual(text("one\n", "two\n"));
    expect(await diff("src/a.ts", "unstaged")).toEqual(text("two\n", "three\n"));
  });

  it("has an empty side for a new and a deleted file", async () => {
    write("new.ts", "x\n");
    expect(await diff("new.ts", "unstaged")).toEqual(text("", "x\n"));
    rmSync(join(repo, "src/a.ts"));
    expect(await diff("src/a.ts", "unstaged")).toEqual(text("one\n", ""));
    git("add", "src/a.ts");
    expect(await diff("src/a.ts", "staged")).toEqual(text("one\n", ""));
    git("add", "new.ts");
    expect(await diff("new.ts", "staged")).toEqual(text("", "x\n"));
  });

  it("compares a renamed file with its old name", async () => {
    git("mv", "src/a.ts", "src/b.ts");
    expect(await diff("src/b.ts", "staged")).toEqual(text("one\n", "one\n"));
  });

  it("shows a file in conflict against yours", async () => {
    git("switch", "-q", "-c", "side");
    write("src/a.ts", "side\n");
    git("commit", "-qam", "side");
    git("switch", "-q", "main");
    write("src/a.ts", "main\n");
    git("commit", "-qam", "main");
    expect(() => git("merge", "-q", "side")).toThrow();
    const read = await diff("src/a.ts", "unstaged");
    expect(read).toMatchObject({ kind: "text", before: "main\n" });
    expect(read.kind === "text" && read.after).toContain("<<<<<<<");
  });

  it("works before the first commit and from a folder inside the repository", async () => {
    git("update-ref", "-d", "HEAD");
    expect(await diff("src/a.ts", "staged")).toEqual(text("", "one\n"));
    expect(await readFileDiff(runGit, join(repo, "src"), "src/a.ts", "staged")).toEqual(
      text("", "one\n"),
    );
  });

  it("reads only the repository's own changes", async () => {
    writeFileSync(join(root, "secret.txt"), "outside\n");
    expect(await diff("../secret.txt", "unstaged")).toEqual({ kind: "gone" });
    expect(await diff("src/a.ts", "unstaged")).toEqual({ kind: "gone" });
    // A link is where it points, not what is there.
    symlinkSync(join(root, "secret.txt"), join(repo, "link"));
    expect(await diff("link", "unstaged")).toEqual(text("", join(root, "secret.txt")));
    git("init", "-q", "inner");
    expect(await diff("inner/", "unstaged")).toMatchObject({ kind: "failed" });
  });

  it("says when a file is binary or too large", async () => {
    write("image.bin", "a\0b");
    write("large.txt", "x".repeat(SIZE_LIMIT + 1));
    expect(await diff("image.bin", "unstaged")).toEqual({ kind: "binary" });
    expect(await diff("large.txt", "unstaged")).toEqual({ kind: "large" });
    git("add", "-A");
    expect(await diff("large.txt", "staged")).toEqual({ kind: "large" });
  });
});
