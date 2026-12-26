// A window is a folder (ADR 0013). Opening one: the repository it is in, or, without Git, the
// folder itself (ADR 0015), becomes a project of agentd's if it isn't one. Also the folder of each window, the recent folders of the welcome screen, and the
// part of the live state a window gets. Git, agentd and the disk checks are injected.

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, sep } from "node:path";

export interface Folder {
  /** The repository's top directory; without Git, the folder. */
  path: string;
  name: string;
}

/** A folder opened before, as the welcome screen lists it. */
export interface RecentFolder extends Folder {
  /** When it was opened last, in milliseconds; null when an earlier version saved it. */
  openedAt: number | null;
}

export interface ShownFolder extends RecentFolder {
  /** Its path as it is shown: `~/src/my-app` for one in the user's home. */
  shown: string;
  /** Its chats with an agent at work now. */
  working: number;
}

export type OpenOutcome =
  | { ok: true; folder: Folder }
  | { ok: false; error: string };

/** What the renderer hears of an open it asked for. */
export type OpenResult =
  | { state: "opened" }
  | { state: "cancelled" }
  | { state: "refused"; error: string };

export interface FolderSystem {
  isDirectory(path: string): Promise<boolean>;
  /** The path without links, as agentd keeps a project's. */
  realPath(path: string): Promise<string>;
  /** Runs `git` in `cwd`, in English; `code` is null when it could not run. */
  git(
    args: string[],
    cwd: string,
  ): Promise<{ code: number | null; stdout: string; stderr: string }>;
}

export interface FolderDeps extends FolderSystem {
  /** Resolves once the service runs; throws its problem when it won't. */
  ready(): Promise<void>;
  projects(): Promise<{ name: string; path: string }[]>;
  /** Registers a folder, under its directory's name when none is given. */
  register(path: string, name?: string): Promise<void>;
}

/** How many names are tried for a project whose directory's name is taken. */
const NAME_TRIES = 50;

export const folderAt = (path: string): Folder => ({ path, name: basename(path) || path });

const refuse = (error: string): OpenOutcome => ({ ok: false, error });

/** Git's first line of complaint, without its `fatal: `. */
const complaint = (stderr: string) =>
  stderr.trim().split("\n")[0].replace(/^(fatal|error): /, "") || "no reason given";

export class FolderOpener {
  /** One folder is opened at a time, so a folder asked for twice is registered once. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: FolderDeps) {}

  open(path: string): Promise<OpenOutcome> {
    return this.inTurn(() => this.openNow(path));
  }

  private inTurn(run: () => Promise<OpenOutcome>): Promise<OpenOutcome> {
    const next = this.queue.then(run).catch((error: unknown) =>
      refuse(error instanceof Error ? error.message : String(error)),
    );
    this.queue = next;
    return next;
  }

  private async openNow(path: string): Promise<OpenOutcome> {
    const { name } = folderAt(path);
    if (!(await this.deps.isDirectory(path))) return refuse(`${name} is no longer there.`);
    const top = await this.deps.git(["rev-parse", "--show-toplevel"], path);
    if (top.code === null) {
      return refuse("Git could not be run. Install it, then open the folder again.");
    }
    const hasGit = top.code === 0;
    if (!hasGit && !/not a git repository/i.test(top.stderr)) {
      return refuse(`Git can't use ${name}: ${complaint(top.stderr)}`);
    }
    const folder = folderAt(
      hasGit ? top.stdout.replace(/\r?\n$/, "") : await this.deps.realPath(path),
    );
    await this.deps.ready();
    const projects = await this.deps.projects();
    if (!projects.some((project) => project.path === folder.path)) {
      // agentd takes a repository's base branch from the one checked out.
      const head = hasGit
        ? await this.deps.git(["symbolic-ref", "--quiet", "HEAD"], folder.path)
        : null;
      if (head !== null && head.code !== 0) {
        return refuse(
          `${folder.name} has no branch checked out. Check one out, then open it again.`,
        );
      }
      await this.register(folder);
    }
    return { ok: true, folder };
  }

  /** A project's name is unique in agentd: a second `my-app` becomes `my-app-2`. */
  private async register({ path, name }: Folder): Promise<void> {
    for (let n = 1; ; n += 1) {
      try {
        return await this.deps.register(path, n === 1 ? undefined : `${name}-${n}`);
      } catch (error) {
        const taken = error instanceof Error && /^project '.*' already exists$/.test(error.message);
        if (!taken || n === NAME_TRIES) throw error;
      }
    }
  }
}

const MAX_RECENT = 10;

interface StoredFolder {
  path: string;
  at: number | null;
}

/** An entry of the file: a path and when it was opened, or the path alone, as an earlier
 *  version saved it. */
function asStored(entry: unknown): StoredFolder[] {
  const { path, at } = (
    typeof entry === "object" && entry !== null ? entry : { path: entry }
  ) as Record<string, unknown>;
  if (typeof path !== "string" || !isAbsolute(path)) return [];
  return [{ path, at: typeof at === "number" && Number.isFinite(at) ? at : null }];
}

/** The folders opened last, the latest first: <home>/desktop/recent-folders.json. In the home,
 *  as the layouts are, so a run with a temporary home leaves your real list alone. */
export class RecentFolders {
  private readonly dir: string;
  private readonly file: string;
  /** Changes run one after another: each reads what the last one wrote. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(home: string) {
    this.dir = join(home, "desktop");
    this.file = join(this.dir, "recent-folders.json");
  }

  async list(): Promise<RecentFolder[]> {
    return (await this.stored()).map(({ path, at }) => ({ ...folderAt(path), openedAt: at }));
  }

  add(path: string, at = Date.now()): Promise<void> {
    return this.change((all) => [{ path, at }, ...all.filter((each) => each.path !== path)]);
  }

  remove(path: string): Promise<void> {
    return this.change((all) => all.filter((each) => each.path !== path));
  }

  private async stored(): Promise<StoredFolder[]> {
    try {
      const stored: unknown = JSON.parse(await readFile(this.file, "utf8"));
      if (!Array.isArray(stored)) return [];
      return stored.flatMap(asStored);
    } catch {
      return []; // none yet, or damaged: the next change writes a new one
    }
  }

  private change(edit: (all: StoredFolder[]) => StoredFolder[]): Promise<void> {
    const write = async () => {
      const kept = edit(await this.stored()).slice(0, MAX_RECENT);
      await mkdir(this.dir, { recursive: true });
      const temporary = `${this.file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(kept));
        await rename(temporary, this.file);
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
    };
    const changed = this.queue.then(write);
    this.queue = changed.catch(() => {});
    return changed;
  }
}

/** The app's windows, each with its folder, or null while it shows the welcome screen. */
export class FolderWindows<W> {
  /** The window used last is the last one. */
  private readonly folders = new Map<W, Folder | null>();

  add(window: W): void {
    this.folders.set(window, null);
  }

  remove(window: W): void {
    this.folders.delete(window);
  }

  assign(window: W, folder: Folder): void {
    this.folders.delete(window);
    this.folders.set(window, folder);
  }

  /** The window came to the front. */
  used(window: W): void {
    const folder = this.folders.get(window);
    if (folder === undefined) return;
    this.folders.delete(window);
    this.folders.set(window, folder);
  }

  all(): W[] {
    return [...this.folders.keys()];
  }

  folderOf(window: W): Folder | null {
    return this.folders.get(window) ?? null;
  }

  windowOf(path: string): W | null {
    for (const [window, folder] of this.folders) if (folder?.path === path) return window;
    return null;
  }

  lastWindow(): W | null {
    return this.all().at(-1) ?? null;
  }

  lastFolder(): Folder | null {
    return [...this.folders.values()].findLast((folder) => folder !== null) ?? null;
  }
}

interface StateProject {
  name?: unknown;
  path?: unknown;
  agents?: unknown;
}

const projectsOf = (state: unknown): StateProject[] => {
  const projects = (state as { projects?: unknown } | null)?.projects;
  return Array.isArray(projects) ? projects.filter((each) => each !== null) : [];
};

/** The recent folders with what the live state knows of them: the project's name, and how many
 *  of its chats have an agent at work. */
export function shownFolders(
  recent: readonly RecentFolder[],
  state: unknown,
  home: string,
): ShownFolder[] {
  const projects = projectsOf(state);
  return recent.map((folder) => {
    const project = projects.find(({ path }) => path === folder.path);
    return {
      ...folder,
      name: typeof project?.name === "string" ? project.name : folder.name,
      shown: folder.path.startsWith(`${home}${sep}`)
        ? `~${folder.path.slice(home.length)}`
        : folder.path,
      working: workingChats(project?.agents),
    };
  });
}

/** A chat is its lead, an agent no other here started, and the agents below it. */
function workingChats(agents: unknown): number {
  const all = (Array.isArray(agents) ? agents : []) as {
    id?: unknown;
    parent_id?: unknown;
    status?: unknown;
  }[];
  const parents = new Map(all.map(({ id, parent_id }) => [id, parent_id]));
  const lead = (id: unknown): unknown => {
    const seen = new Set<unknown>();
    while (!seen.has(id) && parents.has(parents.get(id))) {
      seen.add(id);
      id = parents.get(id);
    }
    return id;
  };
  return new Set(all.filter(({ status }) => status === "running").map(({ id }) => lead(id))).size;
}

/** The live state (the body of `/api/state`) for the window of the folder at `path`: its
 *  project alone, with that project's decisions and those of no project, and its settings
 *  beside yours. */
export function folderState(state: unknown, path: string | null): unknown {
  if (typeof state !== "object" || state === null) return null;
  const projects = projectsOf(state).filter((project) => path !== null && project.path === path);
  const names = new Set(projects.map((project) => project.name));
  const { decisions, settings } = state as { decisions?: unknown; settings?: unknown };
  return {
    ...state,
    projects,
    decisions: (Array.isArray(decisions) ? decisions : []).filter(
      (decision: { project?: unknown }) => decision.project == null || names.has(decision.project),
    ),
    ...(typeof settings === "object" &&
      settings !== null && { settings: ownSettings(settings, names) }),
  };
}

/** The settings with only the named projects' own. */
function ownSettings(settings: object, names: Set<unknown>): object {
  const { projects } = settings as { projects?: unknown };
  const all = typeof projects === "object" && projects !== null ? projects : {};
  return {
    ...settings,
    projects: Object.fromEntries(Object.entries(all).filter(([name]) => names.has(name))),
  };
}

/** The path of the project an agent is in, or null for one the live state doesn't have. */
export function folderOfAgent(state: unknown, id: string): string | null {
  const project = projectsOf(state).find(
    ({ agents }) => Array.isArray(agents) && agents.some((agent) => agent?.id === id),
  );
  return typeof project?.path === "string" ? project.path : null;
}
