// Clone repository… and New project on the welcome screen: each makes a folder in the one you
// picked, then opens it as Open Folder does (folders.ts). Nothing that is already there is
// written over. The disk, `git` and the opening are injected.

import { basename, isAbsolute, join } from "node:path";

import type { FolderSystem, OpenOutcome } from "./folders";
import { withoutCredentials } from "./source";

export interface NewFolderDeps {
  /** Answers at once: for `init` and the checks. */
  git: FolderSystem["git"];
  /** Talks to a remote: it may take long, and never asks for a password. */
  cloneGit: FolderSystem["git"];
  /** Makes one directory; throws with the code EEXIST when something has its name. */
  makeDirectory(path: string): Promise<void>;
  /** Removes a directory only when it is empty. */
  removeEmpty(path: string): Promise<void>;
  open(path: string): Promise<OpenOutcome>;
}

type Checked = { ok: true; name: string } | { ok: false; error: string };

const refuse = (error: string) => ({ ok: false as const, error });

const isFolderName = (name: string) =>
  name !== "" && name !== "." && name !== ".." && !/[/\\\u0000-\u001f]/.test(name);

/** The folder a repository's URL is cloned into: its last part without `.git`, as git names it. */
export function checkCloneUrl(text: string): Checked {
  const url = text.trim();
  const isUrl = /^(https?|ssh|git|file):\/\/[^\s/]*\/\S/i.test(url);
  // `git@host:owner/my-app.git`; `ext::…` is a command, not a place.
  const isScp = /^[^\s/:-][^\s/:]*:(?!:)\S+$/.test(url) && !url.includes("://");
  if (!isUrl && !isScp && !isAbsolute(url)) {
    return refuse("Enter the repository's URL, such as https://github.com/owner/my-app.git.");
  }
  const name = (url.replace(/\/+$/, "").split(/[/:]/).at(-1) ?? "").replace(/\.git$/, "");
  return isFolderName(name) ? { ok: true, name } : refuse("The URL doesn't name a repository.");
}

export function checkProjectName(text: string): Checked {
  const name = text.trim();
  if (name === "") return refuse("Enter a name for the project.");
  return isFolderName(name)
    ? { ok: true, name }
    : refuse("A project's name is a folder's name: it can't have a slash in it.");
}

/** Why `git clone` failed, in one line and without credentials. */
export function cloneReason(stderr: string): string {
  const lines = withoutCredentials(stderr)
    .split(/\r?\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^(hint|warning|Cloning into)\b/.test(line));
  if (lines.some((line) => /terminal prompts disabled/.test(line))) {
    return "It doesn't exist, or it is private and Git has no sign-in saved for it.";
  }
  const at = lines.findIndex((line) => /^(fatal|error):/.test(line));
  // Over SSH the reason is the line before git's own: "Permission denied (publickey)."
  const vague = at > 0 && /could not read from remote repository/i.test(lines[at]);
  const line = lines[vague ? at - 1 : Math.max(at, 0)] ?? "Git gave no reason.";
  return line.replace(/^(fatal|error): /i, "");
}

/** Opens the folder just made. It stays when it can't be opened, so the reason says it is there. */
async function openMade(
  deps: NewFolderDeps,
  path: string,
  made: "cloned" | "created",
): Promise<OpenOutcome> {
  const outcome = await deps.open(path);
  if (outcome.ok) return outcome;
  return refuse(`${basename(path)} was ${made}, but can't be opened: ${outcome.error}`);
}

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function cloneRepository(
  deps: NewFolderDeps,
  url: string,
  parent: string,
): Promise<OpenOutcome> {
  const checked = checkCloneUrl(url);
  if (!checked.ok) return checked;
  const { name } = checked;
  try {
    // git itself refuses a folder that is there and not empty.
    const { code, stderr } = await deps.cloneGit(["clone", "--", url.trim(), name], parent);
    if (code === null) return refuse("Git could not be run. Install it, then clone again.");
    if (code !== 0) return refuse(`Can't clone ${name}: ${cloneReason(stderr)}`);
  } catch (error) {
    return refuse(`Can't clone ${name}: ${said(error)}`);
  }
  return openMade(deps, join(parent, name), "cloned");
}

export async function createProject(
  deps: NewFolderDeps,
  text: string,
  withGit: boolean,
  parent: string,
): Promise<OpenOutcome> {
  const checked = checkProjectName(text);
  if (!checked.ok) return checked;
  const { name } = checked;
  const path = join(parent, name);
  try {
    if (!withGit) {
      // Opening a folder inside a repository opens the whole repository.
      const top = await deps.git(["rev-parse", "--show-toplevel"], parent);
      if (top.code === 0) {
        const repo = basename(top.stdout.replace(/\r?\n$/, ""));
        return refuse(
          `That place is inside the Git repository ${repo}. Pick another, or create the project with Git.`,
        );
      }
    }
    await deps.makeDirectory(path);
  } catch (error) {
    const taken = (error as { code?: unknown } | null)?.code === "EEXIST";
    return refuse(
      taken
        ? `${name} already exists in ${basename(parent) || parent}.`
        : `Can't create ${name}: ${said(error)}`,
    );
  }
  if (withGit) {
    const problem = await initialize(deps, path);
    if (problem !== null) {
      await deps.removeEmpty(path).catch(() => {}); // git left something in it: it stays
      return refuse(problem);
    }
  }
  return openMade(deps, path, "created");
}

/** Makes the folder a repository, on the branch your Git starts with; what went wrong, or null. */
async function initialize(deps: NewFolderDeps, path: string): Promise<string | null> {
  try {
    const { code, stderr } = await deps.git(["init", "--quiet"], path);
    if (code === null) return "Git could not be run. Install it, or create the project without Git.";
    return code === 0 ? null : `Can't create ${basename(path)}: ${cloneReason(stderr)}`;
  } catch (error) {
    return `Can't create ${basename(path)}: ${said(error)}`;
  }
}
