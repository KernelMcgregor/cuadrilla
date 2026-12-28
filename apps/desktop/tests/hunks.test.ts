// Stage hunk and Unstage hunk, on real repositories: only the hunk's lines move between what is
// staged and what isn't, the file on the disk stays as it is, and one that changed is refused.

import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readFileDiff, type Side } from "../src/main/fileDiff";
import type { GitRunner } from "../src/main/git";
import { type Hunk, splitPatch } from "../src/main/hunks";
import { SourceControl } from "../src/main/source";
import { GIT_ENV } from "./fixtures/repo";

const runGit: GitRunner = async (args, cwd) =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8", stdio: "pipe" });

let root: string;
let repo: string;
let source: SourceControl;
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repo, env: GIT_ENV, encoding: "utf8", stdio: "pipe" });
const bytes = (...args: string[]) => execFileSync("git", args, { cwd: repo, env: GIT_ENV });
const write = (file: string, text: string | Buffer) => writeFileSync(join(repo, file), text);
const commit = (file: string, text: string | Buffer) => {
  write(file, text);
  git("add", "-A");
  git("commit", "-q", "-m", file);
};
const hunks = async (path: string, side: Side, folder = repo): Promise<Hunk[]> => {
  const read = await readFileDiff(runGit, folder, path, side);
  return (read.kind === "text" && read.hunks) || [];
};
const headers = async (path: string, side: Side) =>
  (await hunks(path, side)).map((hunk) => hunk.header);
/** Ten lines, some of them replaced. */
const ten = (changed: Record<number, string> = {}, end = "\n") =>
  Array.from({ length: 10 }, (_, i) => changed[i + 1] ?? `line ${i + 1}`).join("\n") + end;
const ok = { ok: true };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hunks-"));
  repo = join(root, "my-app");
  execFileSync("git", ["init", "-q", "-b", "main", repo], { env: GIT_ENV });
  source = new SourceControl(runGit, runGit, async () => {});
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("Stage hunk and Unstage hunk", () => {
  it("stages one hunk of two and commits it, and leaves the other", async () => {
    commit("a.txt", ten());
    const now = ten({ 2: "two", 8: "eight\nand a half" });
    write("a.txt", now);
    const [first, second] = await hunks("a.txt", "unstaged");
    expect([first.header, second.header]).toEqual(["@@ -1,3 +1,3 @@", "@@ -7,3 +7,4 @@"]);
    expect(await source.stageHunk(repo, "a.txt", second)).toEqual(ok);
    expect(git("show", ":0:a.txt")).toBe(ten({ 8: "eight\nand a half" }));
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe(now);
    expect(await headers("a.txt", "unstaged")).toEqual(["@@ -1,3 +1,3 @@"]);
    expect(await source.commit(repo, "eight")).toEqual(ok);
    expect(git("show", "HEAD:a.txt")).toBe(ten({ 8: "eight\nand a half" }));
    expect(git("status", "--porcelain")).toBe(" M a.txt\n");
  });

  it("unstages one hunk of two", async () => {
    commit("a.txt", ten());
    write("a.txt", ten({ 2: "two", 8: "eight" }));
    git("add", "-A");
    const [first] = await hunks("a.txt", "staged");
    expect(await source.unstageHunk(repo, "a.txt", first)).toEqual(ok);
    expect(git("show", ":0:a.txt")).toBe(ten({ 8: "eight" }));
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe(ten({ 2: "two", 8: "eight" }));
  });

  it("refuses a hunk that changed since, or that is staged already", async () => {
    commit("a.txt", ten());
    write("a.txt", ten({ 2: "two", 8: "eight" }));
    const [first] = await hunks("a.txt", "unstaged");
    write("a.txt", ten({ 2: "another two", 8: "eight" }));
    const refused = { ok: false, error: "That hunk of a.txt has changed since. Look at it again." };
    expect(await source.stageHunk(repo, "a.txt", first)).toEqual(refused);
    const [now] = await hunks("a.txt", "unstaged");
    expect(await source.stageHunk(repo, "a.txt", now)).toEqual(ok);
    expect(await source.stageHunk(repo, "a.txt", now)).toEqual(refused);
    expect(git("show", ":0:a.txt")).toBe(ten({ 2: "another two" }));
    expect(await source.stageHunk(repo, "../b.txt", now)).toMatchObject({ ok: false });
    expect(await source.unstageHunk(repo, "b.txt", now)).toMatchObject({ ok: false });
  });

  it("tells two hunks with the same lines apart", async () => {
    const twice = "a\nx\nb\n1\n2\n3\na\nx\nb\n";
    commit("a.txt", twice);
    write("a.txt", twice.replaceAll("x", "y"));
    const [first, second] = await hunks("a.txt", "unstaged");
    expect(first.id).toBe(second.id);
    expect(await source.stageHunk(repo, "a.txt", second)).toEqual(ok);
    expect(git("show", ":0:a.txt")).toBe("a\nx\nb\n1\n2\n3\na\ny\nb\n");
  });

  it("keeps the bytes: another encoding, CRLF, and no newline at the end", async () => {
    git("config", "core.autocrlf", "false");
    const text = (two: string, last: string) => Buffer.from(`caf\xe9\r\n${two}\r\n3\r\n4\r\n5\r\n${last}`, "latin1");
    commit("a.txt", text("2", "6"));
    write("a.txt", text("\xfc", "\xe8"));
    const [first, last] = await hunks("a.txt", "unstaged");
    expect(await source.stageHunk(repo, "a.txt", last)).toEqual(ok);
    expect(bytes("show", ":0:a.txt").equals(text("2", "\xe8"))).toBe(true);
    expect(await source.stageHunk(repo, "a.txt", first)).toEqual(ok);
    expect(git("diff", "--name-only")).toBe("");
    const [staged] = await hunks("a.txt", "staged");
    expect(await source.unstageHunk(repo, "a.txt", staged)).toEqual(ok);
    expect(bytes("show", ":0:a.txt").equals(text("2", "\xe8"))).toBe(true);
  });

  it("works where the working tree has CRLF and the repository LF", async () => {
    git("config", "core.autocrlf", "true");
    commit("a.txt", ten().replaceAll("\n", "\r\n"));
    write("a.txt", ten({ 2: "two", 8: "eight" }).replaceAll("\n", "\r\n"));
    const [first] = await hunks("a.txt", "unstaged");
    expect(await source.stageHunk(repo, "a.txt", first)).toEqual(ok);
    expect(git("show", ":0:a.txt")).toBe(ten({ 2: "two" }));
  });

  it("leaves a rename and a changed mode as they are", async () => {
    commit("old.txt", ten());
    git("mv", "old.txt", "new.txt");
    write("new.txt", ten({ 2: "two", 8: "eight" }));
    git("add", "-A");
    const [, second] = await hunks("new.txt", "staged");
    expect(await source.unstageHunk(repo, "new.txt", second)).toEqual(ok);
    expect(git("show", ":0:new.txt")).toBe(ten({ 2: "two" }));
    expect(git("diff", "--cached", "-M", "--name-status")).toMatch(/^R\d+\told\.txt\tnew\.txt\n$/);
    git("commit", "-q", "-m", "renamed");
    chmodSync(join(repo, "new.txt"), 0o755);
    const [only] = await hunks("new.txt", "unstaged");
    expect(await source.stageHunk(repo, "new.txt", only)).toEqual(ok);
    expect(git("ls-files", "-s", "new.txt")).toMatch(/^100644/);
    expect(git("diff", "--summary")).toContain("mode change");
  });

  it.each(["with space.txt", "été \"x\".txt", "*.txt", ":(top)a.txt", "b/b/a.txt", "tab\there.txt"])(
    "takes the name %j as it is, from a folder inside the repository too",
    async (name) => {
      execFileSync("mkdir", ["-p", join(repo, "b/b")]);
      commit(name, ten());
      write(name, ten({ 2: "two", 8: "eight" }));
      const folder = join(repo, "b");
      const [first] = await hunks(name, "unstaged", folder);
      expect(await source.stageHunk(folder, name, first)).toEqual(ok);
      expect(git("show", `:0:${name}`)).toBe(ten({ 2: "two" }));
      const [staged] = await hunks(name, "staged", folder);
      expect(await source.unstageHunk(folder, name, staged)).toEqual(ok);
      expect(git("diff", "--cached", "--name-only")).toBe("");
    },
  );

  it("isn't moved by the user's own settings for diffs", async () => {
    commit("a.txt", ten());
    write("a.txt", ten({ 2: "two  ", 8: "eight" }));
    const before = await hunks("a.txt", "unstaged");
    for (const [key, value] of [
      ["diff.noprefix", "true"],
      ["diff.mnemonicPrefix", "true"],
      ["diff.context", "9"],
      ["diff.interHunkContext", "9"],
      ["diff.external", "false"],
      ["color.ui", "always"],
      ["apply.whitespace", "error"],
    ])
      git("config", key, value);
    expect(await hunks("a.txt", "unstaged")).toEqual(before);
    expect(await source.stageHunk(repo, "a.txt", before[0])).toEqual(ok);
    expect(git("show", ":0:a.txt")).toBe(ten({ 2: "two  " }));
  });

  it("has none for a new, a deleted or a binary file: those are staged whole", async () => {
    commit("gone.txt", ten());
    commit("image.bin", "a\0b");
    rmSync(join(repo, "gone.txt"));
    write("new.txt", ten());
    write("image.bin", "a\0c");
    for (const path of ["gone.txt", "new.txt", "image.bin"])
      expect(await hunks(path, "unstaged")).toEqual([]);
    git("add", "-A");
    for (const path of ["gone.txt", "new.txt", "image.bin"])
      expect(await hunks(path, "staged")).toEqual([]);
  });

  it("empties a file and fills one", async () => {
    commit("a.txt", "one\n");
    write("a.txt", "");
    const [emptied] = await hunks("a.txt", "unstaged");
    expect(await source.stageHunk(repo, "a.txt", emptied)).toEqual(ok);
    expect(git("show", ":0:a.txt")).toBe("");
    git("commit", "-q", "-m", "empty");
    write("a.txt", "two\n");
    const [filled] = await hunks("a.txt", "unstaged");
    expect(filled.header).toBe("@@ -0,0 +1 @@");
    expect(await source.stageHunk(repo, "a.txt", filled)).toEqual(ok);
    expect(git("show", ":0:a.txt")).toBe("two\n");
  });

  it("stages in the repository named, of a folder with two", async () => {
    const backend = join(root, "backend");
    execFileSync("git", ["init", "-q", "-b", "main", backend], { env: GIT_ENV });
    commit("a.txt", ten());
    execFileSync("git", ["pull", "-q", repo, "main"], { cwd: backend, env: GIT_ENV });
    for (const each of [repo, backend])
      writeFileSync(join(each, "a.txt"), ten({ 2: "two", 8: "eight" }));
    const [first] = await hunks("a.txt", "unstaged", backend);
    expect(await source.stageHunk(backend, "a.txt", first)).toEqual(ok);
    expect(git("diff", "--cached", "--name-only")).toBe("");
    const staged = execFileSync("git", ["show", ":0:a.txt"], { cwd: backend, encoding: "utf8" });
    expect(staged).toBe(ten({ 2: "two" }));
  });
});

describe("splitPatch", () => {
  it("refuses what isn't the lines of one file", () => {
    const one = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-1\n+2\n";
    expect(splitPatch(one)?.hunks).toHaveLength(1);
    expect(splitPatch(one + one)).toBeNull();
    expect(splitPatch("")).toBeNull();
    expect(splitPatch("diff --git a/a b/a\nBinary files a/a and b/a differ\n")).toBeNull();
  });
});
