// cuadrilla's own issues (ADR 0015): one Markdown file each in `.agents/issues/`, so they travel
// with the repository. `T-12-fix-login.md` is issue T-12:
//
//   ---
//   title: Fix the login
//   status: In progress
//   labels: [bug]
//   parent: T-3
//   blocked_by: [T-9]
//   created: 2026-11-02T09:15:00.000Z
//   updated: 2026-11-03T10:00:00.000Z
//   ---
//   The body, in Markdown.
//
//   <!-- comment {"author":"you","at":"2026-11-03T10:00:00.000Z"} -->
//   A comment.
//
// People edit these files too: what cuadrilla doesn't know in the front matter is kept, and a
// file it can't read is a warning, not a failure. The files come with a clone, so they are not
// trusted with the disk: links are never followed.

import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";

import { type Document, parseDocument } from "yaml";

import type { Comment } from "../types.js";
import {
  changedLabels,
  DEFAULT_COLUMNS,
  type IssueChange,
  type IssueTracker,
  matchStatus,
  type NewTrackedIssue,
  type SourceAbout,
  type TrackedIssue,
  TrackerError,
  type TrackerList,
} from "./tracker.js";

export interface LocalTrackerOptions {
  /** The project's folder. */
  project: string;
  /** The statuses: the board's columns, in order. An issue in the last one is closed. */
  columns?: string[];
  /** Who comments are by. */
  author?: string;
  now?: () => number;
}

const FILE = /^(T-([1-9]\d{0,8}))(?:-(.*))?\.md$/;
const FRONT_MATTER = /^﻿?---[ \t]*\r?\n([\s\S]*?)(?:^|\r?\n)---[ \t]*(?:\r?\n|$)/m;
const COMMENT = /^<!-- comment (\{.*\}) -->[ \t]*\r?$/gm;
const MAX_BYTES = 1024 * 1024;

interface IssueFile {
  name: string;
  front: Document;
  /** Everything after the front matter, as it is in the file. */
  rest: string;
  modified: string;
}

export class LocalIssueTracker implements IssueTracker {
  readonly kind = "local" as const;
  private readonly columns: string[];
  private readonly author: string;
  private readonly now: () => number;
  /** Changes run one after another: each reads what the last one wrote. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: LocalTrackerOptions) {
    this.columns = options.columns?.length ? options.columns : DEFAULT_COLUMNS;
    this.author = options.author ?? "you";
    this.now = options.now ?? Date.now;
  }

  statuses(): Promise<string[]> {
    return Promise.resolve([...this.columns]);
  }

  async list(): Promise<TrackerList> {
    const issues = new Map<string, { issue: TrackedIssue; name: string }>();
    const warnings: string[] = [];
    for (const { key, name } of await this.files()) {
      const first = issues.get(key);
      if (first) {
        warnings.push(`${name} has the number of ${first.name}. Rename one of them to show both.`);
        continue;
      }
      try {
        issues.set(key, { issue: this.map(key, await this.read(name)), name });
      } catch (error) {
        if (!(error instanceof TrackerError)) throw error;
        warnings.push(error.message);
      }
    }
    const found = [...issues.values()].map(({ issue }) => issue);
    for (const issue of found) {
      const children = found.filter((each) => each.parent === issue.key);
      if (children.length > 0) {
        issue.subIssues = {
          total: children.length,
          closed: children.filter((child) => child.state === "closed").length,
        };
      }
    }
    return { issues: found, warnings };
  }

  async get(key: string): Promise<TrackedIssue> {
    const found = (await this.list()).issues.find((issue) => issue.key === key);
    if (found) return found;
    // Says why when its file is there but can't be read.
    return this.map(key, await this.read(await this.nameOf(key)));
  }

  async subIssues(key: string): Promise<TrackedIssue[]> {
    return (await this.list()).issues.filter((issue) => issue.parent === key);
  }

  async comments(key: string): Promise<Comment[]> {
    return commentsOf((await this.read(await this.nameOf(key))).rest);
  }

  /** The files have no users: an assignee is only a name someone wrote. */
  me(): Promise<null> {
    return Promise.resolve(null);
  }

  quota(): null {
    return null;
  }

  about(): Promise<SourceAbout> {
    return Promise.resolve({ public: null, enabled: true, labels: null });
  }

  update(key: string, change: IssueChange): Promise<TrackedIssue> {
    return this.change(async () => {
      const file = await this.read(await this.nameOf(key));
      const { front } = file;
      const now = this.map(key, file);
      if (change.title !== undefined) front.set("title", titleOf(change.title));
      if (change.body !== undefined) {
        const comments = file.rest.search(COMMENT);
        const body = escapeMarkers(change.body).trim();
        file.rest = `${body && `\n${body}\n`}${comments === -1 ? "" : `\n${file.rest.slice(comments)}`}`;
      }
      if (change.addLabels?.length || change.removeLabels?.length) {
        front.set("labels", front.createNode(changedLabels(now.labels, change), { flow: true }));
      }
      // The column it is in says more than open or closed: kept when that is right already.
      if (change.state !== undefined && change.state !== now.state) {
        front.set("status", change.state === "closed" ? this.columns.at(-1)! : this.columns[0]);
      }
      front.set("updated", this.stamp());
      await this.write(file);
      return this.get(key);
    });
  }

  addSubIssue(parent: string, child: string): Promise<boolean> {
    return this.link(parent, child, (front) => front.set("parent", parent));
  }

  addBlocker(key: string, blocker: string): Promise<boolean> {
    return this.link(blocker, key, (front) => {
      const now = texts((front.toJS() as Record<string, unknown> | null)?.blocked_by);
      front.set("blocked_by", front.createNode([...new Set([...now, blocker])], { flow: true }));
    });
  }

  /** Writes in the file of `key` what it has to do with `other`, which must be there. */
  private link(other: string, key: string, set: (front: Document) => void): Promise<boolean> {
    return this.change(async () => {
      await this.nameOf(other);
      const file = await this.read(await this.nameOf(key));
      set(file.front);
      file.front.set("updated", this.stamp());
      await this.write(file);
      return true;
    });
  }

  create(issue: NewTrackedIssue): Promise<TrackedIssue> {
    return this.change(async () => {
      const title = titleOf(issue.title);
      const numbers = (await this.files()).map(({ number }) => number);
      const key = `T-${Math.max(0, ...numbers) + 1}`;
      const slug = slugOf(title);
      const front: Document = parseDocument("");
      front.set("title", title);
      front.set("status", this.columns[0]);
      if (issue.labels?.length) front.set("labels", front.createNode(issue.labels, { flow: true }));
      const at = this.stamp();
      front.set("created", at);
      front.set("updated", at);
      const body = escapeMarkers(issue.body ?? "").trim();
      const file: IssueFile = {
        name: `${key}${slug && `-${slug}`}.md`,
        front,
        rest: body && `\n${body}\n`,
        modified: at,
      };
      await this.write(file);
      return this.map(key, file);
    });
  }

  comment(key: string, body: string): Promise<Comment> {
    return this.change(async () => {
      const text = escapeMarkers(body).trim();
      if (text === "") throw new TrackerError("A comment needs some text.");
      const file = await this.read(await this.nameOf(key));
      const at = this.stamp();
      // An author with `-->` or a line's end in it would end the marker early.
      const by = JSON.stringify({ author: this.author, at }).replace(
        /[>\u2028\u2029]/g,
        (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
      );
      file.rest = `${file.rest.trimEnd()}\n\n<!-- comment ${by} -->\n${text}\n`;
      file.front.set("updated", at);
      await this.write(file);
      return commentsOf(file.rest).at(-1)!;
    });
  }

  setStatus(key: string, status: string): Promise<TrackedIssue> {
    return this.change(async () => {
      const column = matchStatus(status, this.columns);
      const file = await this.read(await this.nameOf(key));
      if (this.map(key, file).status !== column) {
        file.front.set("status", column);
        file.front.set("updated", this.stamp());
        await this.write(file);
      }
      return this.get(key);
    });
  }

  // -- files ------------------------------------------------------------------------------------

  /** The folder of the issues, or null when there is none. */
  private folder(): Promise<string | null> {
    return this.inside(".agents/issues");
  }

  /** A folder of the project by its real path, or null when there is none. Refused when it is a
   *  link out of the project. */
  private async inside(name: string): Promise<string | null> {
    let project: string;
    let folder: string;
    try {
      project = await realpath(this.options.project);
      folder = await realpath(join(project, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new TrackerError(`\`${name}\` can't be read.`);
    }
    if (!folder.startsWith(project + sep)) {
      throw new TrackerError(`\`${name}\` is a link out of the project, so it isn't used.`);
    }
    return folder;
  }

  private async makeFolder(): Promise<string> {
    const refuse = () => new TrackerError("`.agents/issues` can't be made.");
    // One at a time: `.agents` may be a link out of the project, where nothing is to be made.
    for (const name of [".agents", ".agents/issues"]) {
      if ((await this.inside(name)) !== null) continue;
      await mkdir(join(this.options.project, name)).catch(() => {
        throw refuse();
      });
    }
    const folder = await this.folder();
    if (folder === null) throw refuse();
    return folder;
  }

  /** The issues' files, the lowest number first. */
  private async files(): Promise<{ key: string; number: number; name: string }[]> {
    const folder = await this.folder();
    if (folder === null) return [];
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => {
      throw new TrackerError("`.agents/issues` can't be read.");
    });
    return entries
      .flatMap((entry) => {
        const match = entry.isFile() ? FILE.exec(entry.name) : null;
        return match ? [{ key: match[1]!, number: Number(match[2]), name: entry.name }] : [];
      })
      .sort((a, b) => a.number - b.number || (a.name < b.name ? -1 : 1));
  }

  private async nameOf(key: string): Promise<string> {
    const file = (await this.files()).find((each) => each.key === key);
    if (!file) throw new TrackerError(`There is no local issue ${key}.`);
    return file.name;
  }

  private async read(name: string): Promise<IssueFile> {
    const folder = await this.folder();
    const refuse = (why: string) => new TrackerError(`.agents/issues/${name} ${why}.`);
    if (folder === null) throw refuse("is gone");
    let text: string;
    let modified: string;
    try {
      // Checked on the opened file, which nothing can swap for a link meanwhile.
      const handle = await open(join(folder, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stats = await handle.stat();
        if (!stats.isFile()) throw refuse("isn't a file");
        if (stats.size > MAX_BYTES) throw refuse("is too large");
        text = await handle.readFile("utf8");
        modified = stats.mtime.toISOString();
      } finally {
        await handle.close();
      }
    } catch (error) {
      throw error instanceof TrackerError ? error : refuse("can't be read");
    }
    const match = FRONT_MATTER.exec(text);
    const matter = match?.index === 0 ? match : null;
    const front = parseDocument(matter?.[1] ?? "");
    if (front.errors.length > 0) throw refuse("has front matter that isn't valid YAML");
    try {
      const values: unknown = front.toJS();
      if (values === null) front.contents = null; // a `~`, which can't be given fields
      if (values !== null && (typeof values !== "object" || Array.isArray(values))) throw new Error();
    } catch {
      throw refuse("has front matter that isn't a list of fields");
    }
    return { name, front, rest: matter ? text.slice(matter[0].length) : text, modified };
  }

  /** Written to a temporary file, then renamed over the old one. */
  private async write(file: IssueFile): Promise<void> {
    const folder = (await this.folder()) ?? (await this.makeFolder());
    const temporary = join(folder, `.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, `---\n${file.front.toString({ lineWidth: 0 })}---\n${file.rest}`, { flag: "wx" });
      await rename(temporary, join(folder, file.name));
    } catch {
      await rm(temporary, { force: true });
      throw new TrackerError(`.agents/issues/${file.name} can't be written.`);
    }
  }

  private change<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => {});
    return next;
  }

  private stamp(): string {
    return new Date(this.now()).toISOString();
  }

  // -- mapping ----------------------------------------------------------------------------------

  private map(key: string, file: IssueFile): TrackedIssue {
    const values = (file.front.toJS() ?? {}) as Record<string, unknown>;
    const status = text(values.status);
    // Written by hand, a status may differ in case; one that is no column is kept as it is.
    const column = this.columns.find((each) => each.toLowerCase() === status?.toLowerCase()) ?? status;
    const updated = time(values.updated) ?? file.modified;
    const parent = text(values.parent)?.replace(/^(?=\d+$)/, "T-") ?? null;
    const comments = file.rest.search(COMMENT);
    return {
      key,
      title: text(values.title) ?? text(FILE.exec(file.name)?.[3]?.replaceAll("-", " ")) ?? key,
      body: (comments === -1 ? file.rest : file.rest.slice(0, comments)).trim(),
      state: column === this.columns.at(-1) ? "closed" : "open",
      status: column,
      labels: texts(values.labels),
      assignees: texts(values.assignees),
      milestone: text(values.milestone),
      parent: parent !== null && parent !== key ? parent : null,
      subIssues: null,
      createdAt: time(values.created) ?? updated,
      updatedAt: updated,
      url: null,
    };
  }
}

function titleOf(given: string): string {
  const title = given.replace(/\s+/g, " ").trim();
  if (title === "") throw new TrackerError("An issue needs a title.");
  return title;
}

function text(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  return String(value).trim() || null;
}

function texts(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).map(text).filter((each) => each !== null);
}

function time(value: unknown): string | null {
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

function slugOf(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 50)
    .replace(/^-+|-+$/g, "");
}

/** Text that holds a comment's marker would be read as one: Markdown shows the entity as `<`. */
const escapeMarkers = (body: string) => body.replace(/^<!-- comment /gm, "&lt;!-- comment ");

function commentsOf(rest: string): Comment[] {
  const markers = [...rest.matchAll(COMMENT)];
  return markers.map((marker, index) => {
    let by: { author?: unknown; at?: unknown } = {};
    try {
      by = JSON.parse(marker[1]!) as typeof by;
    } catch {
      // Edited by hand: the comment is shown without its author.
    }
    return {
      id: String(index + 1),
      author: { login: text(by.author) ?? "unknown", isBot: false },
      body: rest.slice(marker.index + marker[0].length, markers[index + 1]?.index).trim(),
      createdAt: time(by.at) ?? "",
    };
  });
}
