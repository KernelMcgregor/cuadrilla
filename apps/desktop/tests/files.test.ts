// The files of a window's folder for the command palette, on real folders and real `git`.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { listFiles, MAX_BYTES, readText } from "../src/main/files";
import type { GitRunner } from "../src/main/git";
import { GIT_ENV } from "./fixtures/repo";

const git: GitRunner = async (args, cwd) =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8", stdio: "pipe" });

let root: string;
let folder: string;

const write = (path: string, text: string | Buffer = path) => {
  const file = join(folder, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "files-")));
  folder = join(root, "my-app");
  mkdirSync(folder);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("listFiles", () => {
  it("lists a repository's tracked and new files, without ignored or deleted ones", async () => {
    await git(["init", "-q", "-b", "main"], folder);
    write(".gitignore", "dist/\n.env\n");
    write("src/naïve name.ts");
    write("deleted.ts");
    await git(["add", "."], folder);
    rmSync(join(folder, "deleted.ts"));
    write("new.ts");
    write("dist/out.js");
    write(".env");
    const { paths, truncated } = await listFiles(git, folder);
    expect(paths.sort()).toEqual([".gitignore", "new.ts", "src/naïve name.ts"]);
    expect(truncated).toBe(false);
  });

  it("walks a folder without Git, past dependencies, hidden folders and links", async () => {
    write("notes.md");
    write("data/2026/a.csv");
    write("node_modules/left-pad/index.js");
    write(".cache/x");
    symlinkSync(root, join(folder, "up"));
    const { paths } = await listFiles(git, folder);
    expect(paths.sort()).toEqual(["data/2026/a.csv", "notes.md"]);
  });

  it.each(["with", "without"])("stops at the limit %s Git, and says so", async (how) => {
    if (how === "with") await git(["init", "-q"], folder);
    for (const name of ["a", "b", "c"]) write(name);
    expect(await listFiles(git, folder, 2)).toMatchObject({ truncated: true });
    expect((await listFiles(git, folder, 2)).paths).toHaveLength(2);
    expect(await listFiles(git, folder, 3)).toMatchObject({ truncated: false });
  });
});

describe("readText", () => {
  it("reads a file of the folder", async () => {
    write("src/a.ts", "const é = 1;\n");
    expect(await readText(folder, "src/a.ts")).toBe("const é = 1;\n");
  });

  it("refuses a file outside the folder, by its path or through a link", async () => {
    writeFileSync(join(root, "secret"), "x");
    mkdirSync(join(root, "my-app-2"));
    writeFileSync(join(root, "my-app-2/secret"), "x");
    symlinkSync(join(root, "secret"), join(folder, "link"));
    for (const path of ["../secret", "../my-app-2/secret", "link", join(root, "secret")]) {
      await expect(readText(folder, path)).rejects.toThrow("outside the folder");
    }
  });

  it("says why it can't show the others", async () => {
    write("logo.png", Buffer.from([0x89, 0x50, 0, 1]));
    write("big.txt", "x".repeat(MAX_BYTES + 1));
    await expect(readText(folder, "gone.ts")).rejects.toThrow("gone.ts is no longer there.");
    await expect(readText(folder, "logo.png")).rejects.toThrow("logo.png is not a text file.");
    await expect(readText(folder, "big.txt")).rejects.toThrow("big.txt is too large to show");
    mkdirSync(join(folder, "src"));
    await expect(readText(folder, "src")).rejects.toThrow("src is not a file.");
  });
});
