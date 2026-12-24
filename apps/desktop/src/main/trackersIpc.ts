// The renderer's way to its folder's trackers. The folder is the window's own, never one the
// renderer names, and every argument is checked here. A failure comes back as a value: an error
// thrown here reaches the renderer wrapped in Electron's words.

import type { IpcMain, WebContents } from "electron";
import type { NewTrackedIssue, TrackerKind } from "@openfleet/forge";

import type { KeyStore } from "./dictation";
import type { IssueId, Trackers } from "./trackers";

type Args = unknown[];

function sourceOf(value: unknown): TrackerKind {
  if (value !== "github" && value !== "linear" && value !== "local") {
    throw new Error("not an issue source");
  }
  return value;
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`needs ${what}`);
  return value;
}

/** The directory of the issue's repository; absent when the folder has one, or for a source of
 *  the folder's own. It only picks among the folder's trackers: it is never a path. */
function repoOf(value: unknown): string | undefined {
  return value === undefined || value === null ? undefined : text(value, "a repository's name");
}

/** Renamed columns, by their old and new names; none when absent. */
function renames(value: unknown): [string, string][] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("needs renamed columns as pairs of names");
  return value.map((pair: unknown) => {
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new Error("needs renamed columns as pairs of names");
    }
    return [text(pair[0], "a column's name"), text(pair[1], "a column's name")];
  });
}

function newIssue(value: unknown): NewTrackedIssue {
  const { title, body, labels } = (value ?? {}) as Record<string, unknown>;
  return {
    title: text(title, "a title"),
    ...(typeof body === "string" && { body }),
    ...(Array.isArray(labels) && { labels: labels.map((label) => text(label, "labels as text")) }),
  };
}

export function serveTrackers(
  ipc: Pick<IpcMain, "handle">,
  trackers: Trackers,
  folderOf: (sender: WebContents) => string | null,
): void {
  const handle = (name: string, work: (path: string, ...args: Args) => Promise<unknown>) =>
    ipc.handle(`issues:${name}`, async (event, ...args: Args) => {
      try {
        const path = folderOf(event.sender);
        if (path === null) throw new Error("Open a folder first.");
        return { ok: true, data: (await work(path, ...args)) ?? null };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    });
  const issue = (source: unknown, key: unknown) =>
    [sourceOf(source), text(key, "an issue's key")] as const;

  handle("state", (path) => trackers.state(path));
  handle("refresh", (path) => trackers.refresh(path));
  handle("settings", (path) => trackers.loadSettings(path));
  handle("saveSettings", (path, settings, renamed) =>
    trackers.saveSettings(path, settings, renames(renamed)),
  );
  handle("projectFields", (path) => trackers.projectFields(path));
  handle("get", (path, ...args) => trackers.get(path, ...issue(args[0], args[1]), repoOf(args[2])));
  handle("comments", (path, ...args) =>
    trackers.comments(path, ...issue(args[0], args[1]), repoOf(args[2])),
  );
  handle("subIssues", (path, ...args) =>
    trackers.subIssues(path, ...issue(args[0], args[1]), repoOf(args[2])),
  );
  handle("create", (path, source, fields, repo) =>
    trackers.create(path, sourceOf(source), newIssue(fields), repoOf(repo)),
  );
  handle("comment", (path, source, key, body, repo) =>
    trackers.comment(path, ...issue(source, key), text(body, "a comment"), repoOf(repo)),
  );
  handle("setStatus", (path, source, key, status, repo) =>
    trackers.setStatus(path, ...issue(source, key), text(status, "a status"), repoOf(repo)),
  );
  handle("moveTo", (path, source, key, column, repo) =>
    trackers.moveTo(path, ...issue(source, key), text(column, "a column"), repoOf(repo)),
  );
  handle("link", async (path, source, key, chat, repo) => {
    const [kind, name] = issue(source, key);
    const lead = text(chat, "a chat");
    const where = repoOf(repo);
    const { issues } = await trackers.state(path);
    const same = (each: IssueId) =>
      each.source === kind && each.key === name && each.repo === where;
    const url = issues.find(same)?.url ?? null;
    const id = { source: kind, key: name, ...(where !== undefined && { repo: where }) };
    return trackers.link(path, { ...id, url, chat: lead });
  });
}

/** The Linear API key, kept for every folder alike: the renderer may save or forget it, and ask
 *  whether one is kept, never read it. `changed`: after a save or a forget. */
export function serveLinearKey(
  ipc: Pick<IpcMain, "handle">,
  key: Pick<KeyStore, "has" | "save" | "clear">,
  changed: () => Promise<void>,
): void {
  const handle = (name: string, work: (...args: Args) => Promise<unknown>) =>
    ipc.handle(`issues:${name}`, async (_event, ...args: Args) => {
      try {
        return { ok: true, data: (await work(...args)) ?? null };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    });
  handle("hasLinearKey", () => key.has());
  handle("saveLinearKey", async (value) => {
    await key.save(value);
    await changed();
  });
  handle("forgetLinearKey", async () => {
    await key.clear();
    await changed();
  });
}
