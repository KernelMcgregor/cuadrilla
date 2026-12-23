// Clone repository… and New project (src/main/newFolder.ts), with real `git` in a temporary
// directory: what they make, what they refuse, and that they leave alone what is there.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { folderAt, type OpenOutcome } from "../src/main/folders";
import {
  checkCloneUrl,
  checkProjectName,
  cloneReason,
  cloneRepository,
  createProject,
  type NewFolderDeps,
} from "../src/main/newFolder";
import { folderSystem, newFolderSystem } from "../src/main/system";
import { GIT_ENV } from "./fixtures/repo";

let dir: string;
let place: string;
let opened: string[];

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "new-folder-")));
  place = join(dir, "place");
  mkdirSync(place);
  opened = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const deps = (fields: Partial<NewFolderDeps> = {}): NewFolderDeps => ({
  ...newFolderSystem,
  git: folderSystem.git,
  open: async (path): Promise<OpenOutcome> => {
    opened.push(path);
    return { ok: true, folder: folderAt(path) };
  },
  ...fields,
});

function source(): string {
  const path = join(dir, "my-app");
  mkdirSync(path);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: path, env: GIT_ENV });
  git("init", "-q", "-b", "main");
  writeFileSync(join(path, "a.txt"), "a");
  git("add", ".");
  git("commit", "-q", "-m", "start");
  return path;
}

const noGit = async () => ({ code: null, stdout: "", stderr: "" });
const unreachable = async (): Promise<OpenOutcome> => ({
  ok: false,
  error: "agentd is not reachable",
});

describe("checkCloneUrl", () => {
  it.each([
    "https://example.com/owner/my-app.git",
    " https://example.com/owner/my-app/ ",
    "ssh://git@example.com:22/owner/my-app",
    "git@example.com:owner/my-app.git",
    "git@example.com:my-app",
    "file:///src/my-app",
    "/src/my-app",
  ])("names the folder of %s", (url) => {
    expect(checkCloneUrl(url)).toEqual({ ok: true, name: "my-app" });
  });

  it.each(["", "owner/my-app", "--upload-pack=x", "-x:y", "ext::sh -c id", "https://example.com"])(
    "refuses %j",
    (url) => {
      expect(checkCloneUrl(url)).toMatchObject({ ok: false });
    },
  );

  it("refuses a URL that names no folder", () => {
    expect(checkCloneUrl("https://example.com/owner/..")).toEqual({
      ok: false,
      error: "The URL doesn't name a repository.",
    });
  });
});

describe("checkProjectName", () => {
  it("takes a folder's name, trimmed", () => {
    expect(checkProjectName(" my app ")).toEqual({ ok: true, name: "my app" });
  });

  it.each(["", "  ", ".", "..", "a/b", "../a", "a\\b", "a\0b"])("refuses %j", (name) => {
    expect(checkProjectName(name)).toMatchObject({ ok: false });
  });
});

describe("cloneRepository", () => {
  it("clones into the picked folder and opens the clone", async () => {
    const outcome = await cloneRepository(deps(), source(), place);
    const path = join(place, "my-app");
    expect(outcome).toEqual({ ok: true, folder: { path, name: "my-app" } });
    expect(opened).toEqual([path]);
    expect(existsSync(join(path, "a.txt"))).toBe(true);
  });

  it("says why it failed in one line, and opens nothing", async () => {
    const outcome = await cloneRepository(deps(), join(dir, "gone"), place);
    expect(outcome).toEqual({
      ok: false,
      error: `Can't clone gone: repository '${join(dir, "gone")}' does not exist`,
    });
    expect(opened).toEqual([]);
    expect(readdirSync(place)).toEqual([]);
  });

  it("leaves a folder of that name alone", async () => {
    mkdirSync(join(place, "my-app"));
    writeFileSync(join(place, "my-app", "mine.txt"), "mine");
    const outcome = await cloneRepository(deps(), source(), place);
    expect(outcome).toMatchObject({ ok: false, error: expect.stringContaining("already exists") });
    expect(readdirSync(join(place, "my-app"))).toEqual(["mine.txt"]);
  });

  it("says when git is missing or was stopped, and when the clone can't be opened", async () => {
    const url = source();
    expect(await cloneRepository(deps({ cloneGit: noGit }), url, place)).toEqual({
      ok: false,
      error: "Git could not be run. Install it, then clone again.",
    });
    const cloneGit = async () => Promise.reject(new Error("it took too long and was stopped."));
    expect(await cloneRepository(deps({ cloneGit }), url, place)).toEqual({
      ok: false,
      error: "Can't clone my-app: it took too long and was stopped.",
    });
    expect(await cloneRepository(deps({ open: unreachable }), url, place)).toEqual({
      ok: false,
      error: "my-app was cloned, but can't be opened: agentd is not reachable",
    });
  });
});

describe("cloneReason", () => {
  it.each([
    [
      "Cloning into 'my-app'...\nfatal: unable to access 'https://me:secret@example.com/my-app/': Could not resolve host: example.com\n",
      "unable to access 'https://example.com/my-app/': Could not resolve host: example.com",
    ],
    [
      "Cloning into 'my-app'...\nfatal: could not read Username for 'https://example.com': terminal prompts disabled\n",
      "It doesn't exist, or it is private and Git has no sign-in saved for it.",
    ],
    [
      "Cloning into 'my-app'...\ngit@example.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n",
      "git@example.com: Permission denied (publickey).",
    ],
    [
      "Cloning into 'my-app'...\nfatal: Could not read from remote repository.\n",
      "Could not read from remote repository.",
    ],
    ["", "Git gave no reason."],
  ])("is one line without credentials: %j", (stderr, reason) => {
    expect(cloneReason(stderr)).toBe(reason);
  });
});

describe("createProject", () => {
  const path = () => join(place, "my-app");

  it("creates a repository and opens it", async () => {
    expect(await createProject(deps(), " my-app ", true, place)).toMatchObject({ ok: true });
    expect(opened).toEqual([path()]);
    expect(readdirSync(path())).toEqual([".git"]);
  });

  it("creates a plain folder without Git", async () => {
    expect(await createProject(deps(), "my-app", false, place)).toMatchObject({ ok: true });
    expect(opened).toEqual([path()]);
    expect(readdirSync(path())).toEqual([]);
  });

  it("refuses a name that is taken", async () => {
    mkdirSync(path());
    expect(await createProject(deps(), "my-app", true, place)).toEqual({
      ok: false,
      error: "my-app already exists in place.",
    });
    expect(readdirSync(path())).toEqual([]);
    expect(opened).toEqual([]);
  });

  it("inside a repository, creates one with Git and refuses one without", async () => {
    const repo = source();
    expect(await createProject(deps(), "plain", false, repo)).toEqual({
      ok: false,
      error:
        "That place is inside the Git repository my-app. Pick another, or create the project with Git.",
    });
    expect(existsSync(join(repo, "plain"))).toBe(false);
    expect(await createProject(deps(), "nested", true, repo)).toMatchObject({ ok: true });
  });

  it("leaves nothing behind when git is missing, and works without it", async () => {
    expect(await createProject(deps({ git: noGit }), "my-app", true, place)).toEqual({
      ok: false,
      error: "Git could not be run. Install it, or create the project without Git.",
    });
    expect(existsSync(path())).toBe(false);
    expect(await createProject(deps({ git: noGit }), "my-app", false, place)).toMatchObject({
      ok: true,
    });
  });

  it("says that the project is there when it can't be opened", async () => {
    expect(await createProject(deps({ open: unreachable }), "my-app", true, place)).toEqual({
      ok: false,
      error: "my-app was created, but can't be opened: agentd is not reachable",
    });
    expect(existsSync(path())).toBe(true);
  });
});
