import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type ConflictedFile, Conflicts, parseConflicts } from "../src/main/conflicts";
import type { GitRunner } from "../src/main/git";
import { gitReason, SourceControl } from "../src/main/source";
import { GIT_ENV } from "./fixtures/repo";

const ENV = { ...GIT_ENV, LC_ALL: "C" };
const run: GitRunner = async (args, cwd) =>
  execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: "pipe" });
const act: GitRunner = async (args, cwd) => {
  try {
    return await run(args, cwd);
  } catch (error) {
    throw new Error(gitReason(String((error as { stderr?: unknown }).stderr ?? "")));
  }
};

let root: string;
let repo: string;
let conflicts: Conflicts;

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repo, env: ENV, encoding: "utf8", stdio: "pipe" }).trimEnd();
const fails = (...args: string[]) => expect(() => git(...args)).toThrow();
const write = (file: string, text: string | Buffer) => writeFileSync(join(repo, file), text);
const read = (file: string) => readFileSync(join(repo, file), "utf8");
const commit = (message: string) => {
  git("add", "-A");
  git("commit", "-q", "-m", message);
};

const MIDDLE = "2\n3\n4\n5\n6\n7\n8\n";
const TWICE = (first: string, last: string) => `${first}\n${MIDDLE}${last}\n`;

/** main and `mine` both change what `change` writes; mine is checked out. */
function parted(change: (side: "yours" | "theirs") => void, before: () => void = () => {}) {
  before();
  write("same.txt", "same\n");
  commit("first");
  git("branch", "mine");
  change("theirs");
  commit("their change");
  git("switch", "-q", "mine");
  change("yours");
  commit("my change");
}

const twice = () =>
  parted(
    (side) => write("a.txt", TWICE(`${side} top`, `${side} end`)),
    () => write("a.txt", TWICE("top", "end")),
  );

async function text(path = "a.txt") {
  const file = await conflicts.file(repo, path);
  if (file.kind !== "text") throw new Error(`no text: ${JSON.stringify(file)}`);
  return file;
}
const choose = async (index: number, result: string | null) =>
  conflicts.choose(repo, "a.txt", index, result, (await text()).conflicts[index]);

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "conflicts-")));
  repo = join(root, "my-app");
  execFileSync("git", ["init", "-q", "-b", "main", repo], { env: ENV });
  conflicts = new Conflicts(new SourceControl(run, act, async () => {}), run, act);
}, 30_000);
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("parseConflicts", () => {
  it("reads both sides, without what they started from", () => {
    const of = parseConflicts("a\n<<<<<<< HEAD\nx\n||||||| base\no\n=======\ny\n>>>>>>> main\nb\n");
    expect(of).toMatchObject(["a\n", { yours: "x\n", theirs: "y\n", result: null }, "b\n"]);
    expect(parseConflicts("<<<<<<< HEAD\nx\n=======\n>>>>>>> main\n", true)).toMatchObject([{ yours: "", theirs: "x\n" }]);
  });

  it("leaves a heading's underline alone, and refuses markers that don't pair up", () => {
    expect(parseConflicts("Title\n=======\n")).toEqual(["Title\n=======\n"]);
    for (const text of ["<<<<<<< HEAD\nx\n", "x\n>>>>>>> main\n", "<<<<<<< a\n<<<<<<< b\n=======\n>>>>>>> c\n", "<<<<<<< a\n>>>>>>> b\n"])
      expect(parseConflicts(text)).toBeNull();
  });
});

it("tells a heading's underline inside a side from the line between the sides", async () => {
  const section = (side: string) => `Install\n=======\n${side}\n`;
  parted((side) => write("a.txt", section(side)), () => write("a.txt", "old\n"));
  // As Git writes it when nothing of the two is joined.
  fails("merge", "main");
  write("a.txt", `<<<<<<< HEAD\n${section("yours")}=======\n${section("theirs")}>>>>>>> main\n`);
  expect(parseConflicts(read("a.txt"))).toBeNull();
  expect((await text()).conflicts).toEqual([{ yours: section("yours"), theirs: section("theirs"), result: null }]);
  await choose(0, section("theirs"));
  expect(read("a.txt")).toBe(section("theirs"));
});

describe("a merge", () => {
  beforeEach(() => {
    twice();
    fails("merge", "main");
  });

  it("names both branches, the files and what each side changed", async () => {
    expect(await conflicts.read(repo)).toEqual({
      operation: "merge",
      yours: "mine",
      theirs: "main",
      files: [{ path: "a.txt", resolved: false, total: 2, left: 2 }],
    });
    const file: ConflictedFile = await text();
    expect(file.about).toEqual({ yours: "my change", theirs: "their change" });
    expect(file).toMatchObject({
      conflicts: [
        { yours: "yours top\n", theirs: "theirs top\n", result: null },
        { yours: "yours end\n", theirs: "theirs end\n", result: null },
      ],
    });
  });

  it("writes each choice at once, and lets you change it", async () => {
    expect(await choose(1, "both ends")).toEqual({ ok: true });
    expect(read("a.txt")).toContain("<<<<<<<");
    expect((await conflicts.read(repo))?.files[0]).toMatchObject({ total: 2, left: 1 });
    expect(await conflicts.resolve(repo, "a.txt")).toMatchObject({ ok: false });
    await choose(0, "yours top\n");
    expect(read("a.txt")).toBe(TWICE("yours top", "both ends"));
    await choose(0, null);
    expect(read("a.txt")).toMatch(/^<{7} /);
    await choose(0, "");
    expect(read("a.txt")).toBe(`${MIDDLE}both ends\n`);
    expect((await text()).conflicts.map(({ result }) => result)).toEqual(["", "both ends\n"]);
  });

  it("takes two choices in a row, before the file is read again", async () => {
    const [first, second] = (await text()).conflicts;
    expect(await conflicts.choose(repo, "a.txt", 0, "x\n", first)).toEqual({ ok: true });
    expect(await conflicts.choose(repo, "a.txt", 0, "y\n", first)).toEqual({ ok: true });
    expect(await conflicts.choose(repo, "a.txt", 1, "z\n", second)).toEqual({ ok: true });
    expect(await conflicts.choose(repo, "a.txt", 1, "z\n", first)).toMatchObject({ ok: false });
    expect(read("a.txt")).toBe(TWICE("y", "z"));
  });

  it("refuses a choice for a file that something else has written since", async () => {
    const [seen] = (await text()).conflicts;
    write("a.txt", "an agent was here\n");
    expect(await conflicts.choose(repo, "a.txt", 0, "x", seen)).toMatchObject({ ok: false });
    expect(read("a.txt")).toBe("an agent was here\n");
    // It is resolved then, and only to review.
    expect((await conflicts.read(repo))?.files).toEqual([{ path: "a.txt", resolved: false, total: 0, left: 0 }]);
    expect(await conflicts.resolve(repo, "a.txt")).toEqual({ ok: true });
  });

  it("finishes once every file is resolved, without Git's comment in the message", async () => {
    expect(await conflicts.finish(repo)).toMatchObject({ ok: false, error: expect.stringContaining("a.txt") });
    await choose(0, "x\n");
    await choose(1, "y\n");
    expect(await conflicts.resolve(repo, "a.txt")).toEqual({ ok: true });
    expect((await conflicts.read(repo))?.files).toEqual([{ path: "a.txt", resolved: true, total: 0, left: 0 }]);
    expect(await conflicts.finish(repo)).toEqual({ ok: true });
    expect(git("log", "-1", "--format=%B").trim()).toBe("Merge branch 'main' into mine");
    expect(git("rev-parse", "HEAD^2")).toBe(git("rev-parse", "main"));
    expect(await conflicts.read(repo)).toBeNull();
  });

  it("doesn't commit a file that changed after it was marked resolved", async () => {
    write("a.txt", "resolved\n");
    await conflicts.resolve(repo, "a.txt");
    write("a.txt", "and changed\n");
    expect(await conflicts.finish(repo)).toMatchObject({ ok: false, error: expect.stringContaining("has changed since") });
    // Which Git's own abort refuses as well.
    fails("merge", "--abort");
    expect(await conflicts.abort(repo)).toEqual({ ok: true });
    expect(read("a.txt")).toBe(TWICE("yours top", "yours end"));
    expect(git("status", "--porcelain")).toBe("");
  });

  it("puts the conflicts of a file back, resolved or not", async () => {
    write("a.txt", "an agent's\n");
    expect(await conflicts.reopen(repo, ["a.txt"])).toEqual({ ok: true });
    expect((await text()).conflicts).toHaveLength(2);
    write("a.txt", "mine\n");
    await conflicts.resolve(repo, "a.txt");
    expect(await conflicts.reopen(repo, ["a.txt", "../elsewhere"])).toEqual({ ok: true });
    expect((await conflicts.read(repo))?.files[0]).toMatchObject({ resolved: false, left: 2 });
    expect(await conflicts.reopen(repo, ["same.txt"])).toMatchObject({ ok: false });
  });

  it("never writes through a link", async () => {
    const [seen] = (await text()).conflicts;
    const outside = join(root, "outside.txt");
    writeFileSync(outside, read("a.txt"));
    unlinkSync(join(repo, "a.txt"));
    symlinkSync(outside, join(repo, "a.txt"));
    const before = readFileSync(outside, "utf8");
    expect(await conflicts.choose(repo, "a.txt", 0, "x", seen)).toMatchObject({ ok: false });
    expect(readFileSync(outside, "utf8")).toBe(before);
  });
});

it("keeps the file's line ends", async () => {
  parted((side) => write("a.txt", `${side}\r\nend\r\n`), () => write("a.txt", "x\r\nend\r\n"));
  fails("merge", "main");
  await choose(0, "one\ntwo");
  expect(read("a.txt")).toBe("one\r\ntwo\r\nend\r\n");
});

it("takes a file that one side deleted, or that is no text, whole", async () => {
  parted(
    (side) => {
      if (side === "yours") git("rm", "-q", "gone.txt", "kept.txt");
      else for (const name of ["gone.txt", "kept.txt"]) write(name, "changed\n");
      write("logo.bin", Buffer.from([0, side.length, 255]));
    },
    () => {
      for (const name of ["gone.txt", "kept.txt"]) write(name, "x\n");
      write("logo.bin", Buffer.from([0, 1, 255]));
    },
  );
  fails("merge", "main");
  expect((await conflicts.read(repo))?.files.map(({ path, left }) => [path, left])).toEqual([["gone.txt", 1], ["kept.txt", 1], ["logo.bin", 1]]);
  expect(await conflicts.file(repo, "gone.txt")).toMatchObject({ kind: "whole", missing: "yours" });
  expect(await conflicts.file(repo, "logo.bin")).toMatchObject({ kind: "whole", missing: null });
  expect(await conflicts.resolve(repo, "logo.bin")).toMatchObject({ ok: false });
  expect(await conflicts.keep(repo, "gone.txt", "yours")).toEqual({ ok: true });
  expect(await conflicts.keep(repo, "kept.txt", "theirs")).toEqual({ ok: true });
  expect(await conflicts.keep(repo, "logo.bin", "theirs")).toEqual({ ok: true });
  expect(existsSync(join(repo, "gone.txt"))).toBe(false);
  expect(read("kept.txt")).toBe("changed\n");
  expect((await conflicts.read(repo))?.files.every(({ resolved }) => resolved)).toBe(true);
  expect(await conflicts.finish(repo)).toEqual({ ok: true });
});

it("does not take a file that Git was told not to merge for one that is resolved", async () => {
  parted((side) => write("a.txt", `${side}\n`), () => {
    write("a.txt", "x\n");
    write(".gitattributes", "a.txt -merge\n");
  });
  fails("merge", "main");
  expect(await conflicts.file(repo, "a.txt")).toMatchObject({ kind: "whole", missing: null });
  await conflicts.keep(repo, "a.txt", "theirs");
  expect(read("a.txt")).toBe("theirs\n");
});

it("shows a rebase with your commit as yours, and goes on to its next conflict", async () => {
  twice();
  write("a.txt", TWICE("yours top", "again"));
  commit("my second");
  fails("rebase", "main");
  expect(await conflicts.read(repo)).toMatchObject({ operation: "rebase", yours: "mine", theirs: "main" });
  const file = await text();
  expect(file.conflicts[0]).toMatchObject({ yours: "yours top\n", theirs: "theirs top\n" });
  expect(file.about).toEqual({ yours: "my change", theirs: "their change" });
  await choose(0, "theirs top\n");
  await choose(1, "theirs end\n");
  await conflicts.resolve(repo, "a.txt");
  // Nothing is left of the first commit; the second one conflicts.
  expect(await conflicts.finish(repo)).toEqual({ ok: true });
  expect((await conflicts.read(repo))?.files[0]).toMatchObject({ path: "a.txt", resolved: false });
  expect(await conflicts.abort(repo)).toEqual({ ok: true });
  expect(git("log", "-1", "--format=%s")).toBe("my second");
});

it("goes on with a cherry-pick where nothing of a commit is left, up to its next conflict", async () => {
  twice();
  git("switch", "-q", "main");
  write("b.txt", "of main\n");
  commit("another file");
  write("a.txt", TWICE("theirs again", "theirs end"));
  commit("their second");
  git("switch", "-q", "mine");
  fails("cherry-pick", "main~2", "main~1", "main");
  expect(await conflicts.read(repo)).toMatchObject({ operation: "cherry-pick", yours: "mine" });
  // Yours is kept, so the first one changes nothing.
  await conflicts.keep(repo, "a.txt", "yours");
  expect(await conflicts.finish(repo)).toEqual({ ok: true });
  expect(git("log", "-1", "--format=%s")).toBe("another file");
  expect(await conflicts.read(repo)).toMatchObject({ operation: "cherry-pick", files: [{ resolved: false }] });
  await conflicts.keep(repo, "a.txt", "yours");
  expect(await conflicts.finish(repo)).toEqual({ ok: true });
  expect(await conflicts.read(repo)).toBeNull();
  expect(git("log", "-1", "--format=%s")).toBe("another file");
});

it("says why when Git can't go on with a cherry-pick, and doesn't try for ever", async () => {
  twice();
  fails("cherry-pick", "main");
  await conflicts.keep(repo, "a.txt", "yours");
  let skips = 0;
  const stuck: GitRunner = async (args, cwd) => {
    if (!args.includes("--skip")) return act(args, cwd);
    skips += 1;
    throw new Error("fatal: Unable to create 'index.lock': File exists.");
  };
  const held = new Conflicts(new SourceControl(run, stuck, async () => {}), run, stuck);
  expect(await held.finish(repo)).toMatchObject({ ok: false, error: expect.stringContaining("index.lock") });
  expect(skips).toBe(1);
});

it("shows a stash that conflicts, with nothing to finish or abort", async () => {
  write("a.txt", "x\n");
  commit("first");
  write("a.txt", "stashed\n");
  git("stash");
  write("a.txt", "committed\n");
  commit("second");
  fails("stash", "apply");
  expect(await conflicts.read(repo)).toMatchObject({ operation: null, files: [{ path: "a.txt", left: 1 }] });
  expect(await conflicts.abort(repo)).toMatchObject({ ok: false });
  expect(read("a.txt")).toContain("stashed");
});

it("has nothing to say without a conflict", async () => {
  write("a.txt", "x\n");
  commit("first");
  expect(await conflicts.read(repo)).toBeNull();
  expect(await conflicts.read(root)).toBeNull();
  expect(await conflicts.file(repo, "a.txt")).toEqual({ kind: "gone" });
});
