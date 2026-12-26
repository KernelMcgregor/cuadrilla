// Open Folder's logic (src/main/folders.ts): the git check against real repositories,
// registering the folder as a project, the recent folders, and what each window is given.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  FolderOpener,
  type FolderDeps,
  folderOfAgent,
  FolderWindows,
  folderState,
  RecentFolders,
  shownFolders,
} from "../src/main/folders";
import { folderSystem } from "../src/main/system";
import { GIT_ENV } from "./fixtures/repo";

let dir: string;
/** agentd's projects, and the registrations it was asked for. */
let projects: { name: string; path: string }[];
let asked: { path: string; name?: string }[];

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "folders-")));
  projects = [];
  asked = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function folder(name: string): string {
  const path = join(dir, name);
  mkdirSync(path, { recursive: true });
  return path;
}

function repo(name: string): string {
  const path = folder(name);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: path, env: GIT_ENV });
  return path;
}

function opener(fields: Partial<FolderDeps> = {}): FolderOpener {
  return new FolderOpener({
    ...folderSystem,
    ready: async () => {},
    projects: async () => projects,
    // As `Orchestrator.add_project`: a name is taken once.
    register: async (path, name) => {
      asked.push(name === undefined ? { path } : { path, name });
      const chosen = name ?? path.split("/").at(-1)!;
      if (projects.some((project) => project.name === chosen)) {
        throw new Error(`project '${chosen}' already exists`);
      }
      projects.push({ name: chosen, path });
    },
    ...fields,
  });
}

describe("FolderOpener.open", () => {
  it("registers a repository that isn't a project, and opens it", async () => {
    const path = repo("my-app");
    expect(await opener().open(path)).toEqual({ ok: true, folder: { path, name: "my-app" } });
    expect(asked).toEqual([{ path }]);
  });

  it("opens a repository that is a project already, without registering it again", async () => {
    const path = repo("my-app");
    projects = [{ name: "other-name", path }];
    expect(await opener().open(path)).toEqual({ ok: true, folder: { path, name: "my-app" } });
    expect(asked).toEqual([]);
  });

  it("opens the repository a folder is in", async () => {
    const path = repo("my-app");
    expect(await opener().open(folder("my-app/src"))).toEqual({
      ok: true,
      folder: { path, name: "my-app" },
    });
  });

  it("opens a folder that isn't in a git repository as it is, by its real path", async () => {
    const path = folder("notes");
    symlinkSync(path, join(dir, "link"));
    expect(await opener().open(join(dir, "link"))).toEqual({
      ok: true,
      folder: { path, name: "notes" },
    });
    expect(asked).toEqual([{ path }]);
    expect(existsSync(join(path, ".git"))).toBe(false);
  });

  it("refuses a folder that is gone, a bare repository and a missing git", async () => {
    expect(await opener().open(join(dir, "gone"))).toEqual({
      ok: false,
      error: "gone is no longer there.",
    });
    const bare = folder("bare.git");
    execFileSync("git", ["init", "-q", "--bare"], { cwd: bare, env: GIT_ENV });
    const refused = await opener().open(bare);
    expect(refused).toMatchObject({ ok: false });
    expect(refused).toMatchObject({ error: expect.stringContaining("work tree") });
    const git = async () => ({ code: null, stdout: "", stderr: "" });
    expect(await opener({ git }).open(folder("notes"))).toEqual({
      ok: false,
      error: "Git could not be run. Install it, then open the folder again.",
    });
  });

  it("refuses a new project with no branch checked out, but opens a registered one", async () => {
    const path = repo("my-app");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: path, env: GIT_ENV });
    git("commit", "-q", "--allow-empty", "-m", "start");
    git("switch", "-q", "--detach");
    expect(await opener().open(path)).toEqual({
      ok: false,
      error: "my-app has no branch checked out. Check one out, then open it again.",
    });
    projects = [{ name: "my-app", path }];
    expect(await opener().open(path)).toMatchObject({ ok: true });
  });

  it("numbers the project's name when another folder has it", async () => {
    projects = [
      { name: "my-app", path: "/elsewhere/my-app" },
      { name: "my-app-2", path: "/elsewhere/too/my-app" },
    ];
    const path = repo("my-app");
    expect(await opener().open(path)).toMatchObject({ ok: true });
    expect(projects.at(-1)).toEqual({ name: "my-app-3", path });
  });

  it("gives agentd's own error, and the service's", async () => {
    const path = repo("my-app");
    const register = async () => Promise.reject(new Error("agentd is not reachable"));
    expect(await opener({ register }).open(path)).toEqual({
      ok: false,
      error: "agentd is not reachable",
    });
    const ready = async () => Promise.reject(new Error("another program is on port 8790"));
    expect(await opener({ ready }).open(path)).toEqual({
      ok: false,
      error: "another program is on port 8790",
    });
  });

  it("registers a folder once when it is opened twice at the same time", async () => {
    const path = repo("my-app");
    const both = opener();
    await Promise.all([both.open(path), both.open(path)]);
    expect(asked).toEqual([{ path }]);
  });
});

describe("RecentFolders", () => {
  it("keeps the latest first, each once, up to ten, across restarts", async () => {
    const recent = new RecentFolders(dir);
    expect(await recent.list()).toEqual([]);
    for (let n = 1; n <= 12; n += 1) await recent.add(`/src/app-${n}`);
    await recent.add("/src/app-5");
    const kept = (await new RecentFolders(dir).list()).map((each) => each.name);
    expect(kept).toHaveLength(10);
    expect(kept.slice(0, 3)).toEqual(["app-5", "app-12", "app-11"]);
    expect(readdirSync(join(dir, "desktop"))).toEqual(["recent-folders.json"]);
  });

  it("forgets a folder", async () => {
    const recent = new RecentFolders(dir);
    await Promise.all([recent.add("/src/a"), recent.add("/src/b")]);
    await recent.remove("/src/b");
    expect(await recent.list()).toMatchObject([{ path: "/src/a", name: "a" }]);
  });

  it("starts again from a damaged file, and skips what isn't an absolute path", async () => {
    const file = join(folder("desktop"), "recent-folders.json");
    writeFileSync(file, "{not json");
    expect(await new RecentFolders(dir).list()).toEqual([]);
    writeFileSync(file, JSON.stringify(["/src/a", 7, "b"]));
    expect(await new RecentFolders(dir).list()).toEqual([
      { path: "/src/a", name: "a", openedAt: null },
    ]);
  });

  it("knows when each was opened, and keeps the ones saved before it did", async () => {
    writeFileSync(join(folder("desktop"), "recent-folders.json"), JSON.stringify(["/src/old"]));
    await new RecentFolders(dir).add("/src/new", 1_000);
    expect(await new RecentFolders(dir).list()).toEqual([
      { path: "/src/new", name: "new", openedAt: 1_000 },
      { path: "/src/old", name: "old", openedAt: null },
    ]);
  });
});

describe("shownFolders", () => {
  const recent = (path: string) => ({ path, name: "my-app", openedAt: null });

  it("shortens the home, and only the home", () => {
    const shown = (path: string) => shownFolders([recent(path)], null, "/home/dev")[0].shown;
    expect(shown("/home/dev/src/my-app")).toBe("~/src/my-app");
    expect(shown("/home/devs/my-app")).toBe("/home/devs/my-app");
  });

  it("takes the project's name, and counts its chats at work", () => {
    const agents = [
      { id: "lead-1", parent_id: null, status: "waiting" },
      { id: "core-1", parent_id: "lead-1", status: "running" },
      { id: "ui-1", parent_id: "lead-1", status: "running" },
      { id: "lead-2", parent_id: null, status: "running" },
      { id: "lead-3", parent_id: null, status: "done" },
    ];
    const state = { projects: [{ name: "My App", path: "/src/my-app", agents }] };
    const [known, unknown] = shownFolders([recent("/src/my-app"), recent("/src/b")], state, "/me");
    expect(known).toMatchObject({ name: "My App", working: 2 });
    expect(unknown).toMatchObject({ name: "my-app", working: 0 });
  });
});

describe("FolderWindows", () => {
  const A = { path: "/src/a", name: "a" };
  const B = { path: "/src/b", name: "b" };

  it("knows each window's folder, and the window a folder is open in", () => {
    const windows = new FolderWindows<string>();
    windows.add("w1");
    windows.add("w2");
    windows.assign("w2", A);
    expect(windows.folderOf("w1")).toBeNull();
    expect(windows.folderOf("w2")).toEqual(A);
    expect(windows.windowOf("/src/a")).toBe("w2");
    windows.remove("w2");
    expect(windows.windowOf("/src/a")).toBeNull();
    expect(windows.all()).toEqual(["w1"]);
  });

  it("gives the folder used last", () => {
    const windows = new FolderWindows<string>();
    expect(windows.lastFolder()).toBeNull();
    windows.add("w1");
    windows.add("w2");
    windows.assign("w1", A);
    windows.assign("w2", B);
    expect(windows.lastFolder()).toEqual(B);
    windows.used("w1");
    expect(windows.lastFolder()).toEqual(A);
    windows.used("closed");
    expect(windows.all()).not.toContain("closed");
  });
});

describe("the live state of a window", () => {
  const state = {
    projects: [
      { name: "a", path: "/src/a", agents: [{ id: "lead-1a2b" }] },
      { name: "b", path: "/src/b", agents: [{ id: "lead-3c4d" }] },
    ],
    decisions: [
      { id: 1, project: "a" },
      { id: 2, project: "b" },
      { id: 3, project: null },
    ],
    providers: [{ name: "claude" }],
  };

  it("has the folder's project, its decisions and those of no project", () => {
    expect(folderState(state, "/src/a")).toEqual({
      ...state,
      projects: [state.projects[0]],
      decisions: [state.decisions[0], state.decisions[2]],
    });
  });

  it("has your settings and the folder's own, not another folder's", () => {
    const yours = { lead: { claude: { model: "opus" } } };
    const settings = { global: yours, projects: { a: { worker: {} }, b: { lead: {} } } };
    expect(folderState({ ...state, settings }, "/src/a")).toMatchObject({
      settings: { global: yours, projects: { a: { worker: {} } } },
    });
    expect(folderState({ ...state, settings }, null)).toMatchObject({
      settings: { global: yours, projects: {} },
    });
  });

  it("has no project in a window without a folder, and stays null before the first", () => {
    expect(folderState(state, null)).toMatchObject({ projects: [] });
    expect(folderState(null, "/src/a")).toBeNull();
  });

  it("names an agent's folder", () => {
    expect(folderOfAgent(state, "lead-3c4d")).toBe("/src/b");
    expect(folderOfAgent(state, "gone-0000")).toBeNull();
    expect(folderOfAgent(null, "lead-3c4d")).toBeNull();
  });
});
