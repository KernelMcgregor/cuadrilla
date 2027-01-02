// What the UI may ask of the main process: the service's status and its changes, a newer release,
// the window's folder and opening one, the layout saved for a repo, the appearance, agentd's
// routes, live state, an agent's new events and a chat's record, the agents' terminals, a project's graph and pull
// requests, signing in to their host, the folder's issue trackers, a task's pull request, dictation, and the browser
// preview's tabs.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

import type {
  Comment,
  NewTrackedIssue,
  ProjectField,
  TrackedIssue,
  TrackerKind,
} from "@openfleet/forge";

import type { ChatPush, Method } from "../main/agentd";
import type { BranchList } from "../main/branches";
import type { NewPull, NewPullResult } from "../main/branchPull";
import type { ConflictedFileResult, ConflictState, WhichSide } from "../main/conflicts";
import type { DiagramFormat, DiagramRef } from "../main/diagrams";
import type { DictationSetup, Engine, Fix, Started } from "../main/dictation";
import type { PickedElement } from "../main/elementPick";
import type { FileList } from "../main/files";
import type { BranchChecks, PullsResult } from "../main/forge";
import type { DeviceCode, SignInResult, SignInTarget } from "../main/forgeSignIn";
import type { PullChatResult } from "../main/pullChat";
import type { SyncStatus } from "../main/pullSync";
import type { CheckLogResult, PostResult, PullViewResult } from "../main/pullView";
import type { Folder, OpenResult, ShownFolder } from "../main/folders";
import type { CommitDetails } from "../main/commit";
import type { FileDiff, Side } from "../main/fileDiff";
import type { GitGraph, GitHead } from "../main/git";
import type { TaskWork } from "../main/tasks";
import type { Hunk } from "../main/hunks";
import type { SourceState, SyncAction, SyncResult } from "../main/source";
import type { PreviewLog } from "../main/previewLog";
import type { PreviewTab, Rect, Redrawn, Size, Still } from "../main/previews";
import type { ReleaseStatus } from "../main/release";
import type { RepoSummary } from "../main/repos";
import type {
  ReviewDraftResult,
  ReviewSubmission,
  SubmitReviewResult,
} from "../main/reviewDraft";
import type { ReviewRequestsResult, StartReviewResult } from "../main/reviews";
import type { ServiceStatus } from "../main/service";
import type { ChangeOutcome } from "../main/issueSync";
import type { TerminalInfo } from "../main/terminals";
import type { TrackerSettings, TrackersState } from "../main/trackers";

type CallResult = { ok: true; data: unknown } | { ok: false; error: string };

/** A call that answers with a CallResult: its data, or a thrown error with its message. */
async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const result: CallResult = await ipcRenderer.invoke(channel, ...args);
  if (!result.ok) throw new Error(result.error);
  return result.data as T;
}

const issues = <T>(name: string, ...args: unknown[]) => invoke<T>(`issues:${name}`, ...args);

let lastWatch = 0; // numbers the chats this window follows

const api = {
  service: {
    status: (): Promise<ServiceStatus> => ipcRenderer.invoke("service:status"),
    onStatus(callback: (status: ServiceStatus) => void): () => void {
      const listener = (_event: IpcRendererEvent, status: ServiceStatus) => callback(status);
      ipcRenderer.on("service:status", listener);
      return () => ipcRenderer.removeListener("service:status", listener);
    },
  },
  release: {
    /** The last check for a newer release (release.ts). */
    status: (): Promise<ReleaseStatus> => ipcRenderer.invoke("release:status"),
    onStatus(callback: (status: ReleaseStatus) => void): () => void {
      const listener = (_event: IpcRendererEvent, status: ReleaseStatus) => callback(status);
      ipcRenderer.on("release:status", listener);
      return () => ipcRenderer.removeListener("release:status", listener);
    },
    /** Open a page of the project's Releases in the user's browser (others are ignored). */
    open: (url: string): Promise<void> => ipcRenderer.invoke("release:open", url),
  },
  /** The window's folder (src/main/folders.ts). The main process holds every path: the page
   *  never names one but a recent folder's, a file's within the folder, or what to clone. */
  folder: {
    /** The folder of this window, or null while it has none. */
    current: (): Promise<Folder | null> => ipcRenderer.invoke("folder:current"),
    onChanged(callback: (folder: Folder) => void): () => void {
      const listener = (_event: IpcRendererEvent, folder: Folder) => callback(folder);
      ipcRenderer.on("folder:changed", listener);
      return () => ipcRenderer.removeListener("folder:changed", listener);
    },
    /** The folders opened last, the latest first. */
    recent: (): Promise<ShownFolder[]> => ipcRenderer.invoke("folder:recent"),
    /** Choose a folder in the system's picker and open it. */
    pick: (): Promise<OpenResult> => ipcRenderer.invoke("folder:pick"),
    openRecent: (path: string): Promise<OpenResult> =>
      ipcRenderer.invoke("folder:openRecent", path),
    /** Clone a repository into a folder chosen in the system's picker, and open it. */
    clone: (url: string): Promise<OpenResult> => ipcRenderer.invoke("folder:clone", url),
    /** Make a folder of this name in one chosen in the system's picker, and open it. */
    create: (name: string, withGit: boolean): Promise<OpenResult> =>
      ipcRenderer.invoke("folder:create", name, withGit),
    /** Open System Settings where macOS lets the app read a folder. */
    openPrivacy: (): Promise<void> => ipcRenderer.invoke("folder:openPrivacy"),
    /** The folder's files, by their paths in it (src/main/files.ts). */
    files: (): Promise<FileList> => invoke("folder:files"),
    /** The text of one of them; a thrown error says why it can't be shown. */
    readFile: (path: string): Promise<string> => invoke("folder:readFile", path),
    /** Command Palette… was picked in the menu; returns how to stop listening. */
    onPalette(callback: () => void): () => void {
      const listener = () => callback();
      ipcRenderer.on("folder:palette", listener);
      return () => ipcRenderer.removeListener("folder:palette", listener);
    },
    /** New Chat was picked in the menu; returns how to stop listening. */
    onNewChat(callback: () => void): () => void {
      const listener = () => callback();
      ipcRenderer.on("folder:newChat", listener);
      return () => ipcRenderer.removeListener("folder:newChat", listener);
    },
    /** Whether its window is in full screen. */
    isFullScreen: (): Promise<boolean> => ipcRenderer.invoke("folder:isFullScreen"),
    /** Its window went into full screen, or left it; returns how to stop listening. */
    onFullScreen(callback: (full: boolean) => void): () => void {
      const listener = (_event: IpcRendererEvent, full: boolean) => callback(full);
      ipcRenderer.on("folder:fullScreen", listener);
      return () => ipcRenderer.removeListener("folder:fullScreen", listener);
    },
    /** Settings… was picked in the menu; returns how to stop listening. */
    onSettings(callback: () => void): () => void {
      const listener = () => callback();
      ipcRenderer.on("folder:settings", listener);
      return () => ipcRenderer.removeListener("folder:settings", listener);
    },
  },
  layout: {
    /** The repo's saved layout as stored, unchecked (see `parseLayout`), or null. */
    load: (repo: string): Promise<unknown> => ipcRenderer.invoke("layout:load", repo),
    save: (repo: string, layout: unknown): Promise<void> =>
      ipcRenderer.invoke("layout:save", repo, layout),
  },
  appearance: {
    /** The saved appearance as stored, unchecked (see `parseAppearance`), or null. */
    load: (): Promise<unknown> => ipcRenderer.invoke("appearance:load"),
    /** Saves it, and shows it in the app's other windows. */
    save: (appearance: unknown): Promise<void> => ipcRenderer.invoke("appearance:save", appearance),
    /** A change made in another window, unchecked; returns how to stop listening. */
    onChanged(callback: (appearance: unknown) => void): () => void {
      const listener = (_event: IpcRendererEvent, appearance: unknown) => callback(appearance);
      ipcRenderer.on("appearance:changed", listener);
      return () => ipcRenderer.removeListener("appearance:changed", listener);
    },
  },
  agentd: {
    /** One of the IDE's agentd routes (see `allowed`): its JSON reply, or a thrown error
     *  with agentd's message. */
    call: (method: Method, path: string, body?: unknown): Promise<unknown> =>
      invoke("agentd:call", method, path, body),
    /** The last live state (the body of `/api/state`), or null before the first. */
    current: (): Promise<unknown> => ipcRenderer.invoke("agentd:current"),
    onState(callback: (state: unknown) => void): () => void {
      const listener = (_event: IpcRendererEvent, state: unknown) => callback(state);
      ipcRenderer.on("agentd:state", listener);
      return () => ipcRenderer.removeListener("agentd:state", listener);
    },
    /** The agent's new events (rows of `/api/agents/<id>/events`) after event `after`, until
     *  the returned stop. A window watches one agent at a time: a new watch ends the last. */
    watchEvents(agentId: string, after: number, callback: (rows: unknown[]) => void): () => void {
      const listener = (_event: IpcRendererEvent, id: unknown, rows: unknown) => {
        if (id === agentId && Array.isArray(rows)) callback(rows);
      };
      ipcRenderer.on("agentd:events", listener);
      ipcRenderer.send("agentd:watch", agentId, after);
      return () => {
        ipcRenderer.removeListener("agentd:events", listener);
        ipcRenderer.send("agentd:unwatch", agentId);
      };
    },
    /** What agentd pushes of a chat, its record and its checklists, until the returned stop. A
     *  window can watch several chats. */
    watchChat(chatId: string, callback: (push: ChatPush) => void): () => void {
      const watch = ++lastWatch;
      const listener = (_event: IpcRendererEvent, id: unknown, push: ChatPush) => {
        if (id === watch) callback(push);
      };
      ipcRenderer.on("agentd:chat", listener);
      ipcRenderer.send("agentd:watch-chat", watch, chatId);
      return () => {
        ipcRenderer.removeListener("agentd:chat", listener);
        ipcRenderer.send("agentd:unwatch-chat", watch);
      };
    },
  },
  /** Signing in to GitHub or GitLab with the CLI's device code (src/main/forgeSignIn.ts). */
  forge: {
    /** Runs the sign-in to its end: `onCode` hears the one-time code and its page first. */
    signIn(target: SignInTarget, onCode: (code: DeviceCode) => void): Promise<SignInResult> {
      const listener = (_event: IpcRendererEvent, code: DeviceCode) => onCode(code);
      ipcRenderer.on("forge:signInCode", listener);
      return ipcRenderer
        .invoke("forge:signIn", target)
        .finally(() => ipcRenderer.removeListener("forge:signInCode", listener));
    },
    /** Open the sign-in's page, the one the CLI named, in the user's browser. */
    openPage: (): Promise<void> => ipcRenderer.invoke("forge:signInOpen"),
    cancel: (): Promise<void> => ipcRenderer.invoke("forge:signInCancel"),
  },
  /** The Git of the window's folder. `repo` names one of its repositories, by its directory, when
   *  it holds several (src/main/repos.ts); `chat`, a chat's id, means its worktree in place of
   *  your checkout (src/main/tasks.ts). */
  git: {
    /** The folder's repositories: its own, or those one level down in it; none without Git. */
    repos: (): Promise<RepoSummary[]> => ipcRenderer.invoke("git:repos"),
    /** The commits, branches and worktrees of the live state's project, by name; a thrown error
     *  says why not. */
    async graph(project: string, repo?: string): Promise<GitGraph> {
      const result: CallResult = await ipcRenderer.invoke("git:graph", project, repo);
      if (!result.ok) throw new Error(result.error);
      return result.data as GitGraph;
    },
    /** The branch of the window's folder and its commits to push; null without Git. With several
     *  repositories it has no branch, and says whether one has a remote (null: none has). */
    head: (): Promise<GitHead | null> => ipcRenderer.invoke("git:head"),
    /** The window's folder for Source control: its branch, changes and commits to push and pull;
     *  null without Git. */
    source: (repo?: string): Promise<SourceState | null> => ipcRenderer.invoke("git:source", repo),
    /** What each chat has in its worktree: its changes, and its commits that haven't landed. */
    tasks: (): Promise<TaskWork[]> => ipcRenderer.invoke("git:tasks"),
    /** Fetch, Pull or Push the window's folder; a failure says why, in git's words. */
    sync: (action: SyncAction, repo?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:sync", action, repo),
    /** Make `url` the origin of the window's folder, which has no remote yet. */
    addRemote: (url: string, repo?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:addRemote", url, repo),
    /** A changed file before and after: what is staged of it, or what isn't. */
    diff: (path: string, side: Side, repo?: string, chat?: string): Promise<FileDiff> =>
      ipcRenderer.invoke("git:diff", path, side, repo, chat),
    /** A commit's message and files, by its full hash; null when it can't be read. */
    commitDetails: (hash: string, repo?: string): Promise<CommitDetails | null> =>
      ipcRenderer.invoke("git:commitDetails", hash, repo),
    /** A file that commit changed, before and after it. */
    commitDiff: (hash: string, path: string, repo?: string): Promise<FileDiff> =>
      ipcRenderer.invoke("git:commitDiff", hash, path, repo),
    /** Puts changes in the next commit, or takes them out; paths as `source` lists them. */
    stage: (paths: string[], repo?: string, chat?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:stage", paths, repo, chat),
    unstage: (paths: string[], repo?: string, chat?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:unstage", paths, repo, chat),
    /** The same for one hunk of a file, as `diff` lists them; refused once it has changed. */
    stageHunk: (path: string, hunk: Hunk, repo?: string, chat?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:stageHunk", path, hunk, repo, chat),
    unstageHunk: (path: string, hunk: Hunk, repo?: string, chat?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:unstageHunk", path, hunk, repo, chat),
    /** Undoes what isn't staged of a file; a new file goes to the Trash. */
    discard: (path: string, repo?: string, chat?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:discard", path, repo, chat),
    /** Commits what is staged. `seen`: the branch it is meant for, refused on another. */
    commit: (message: string, repo?: string, chat?: string, seen?: string | null): Promise<SyncResult> =>
      ipcRenderer.invoke("git:commit", message, repo, chat, seen),
    /** Commits what is staged in your checkout and pushes it: to the branch's remote or, with `to`,
     *  to another branch there, one of `remoteBranches` or a new one. */
    commitPush: (message: string, to?: string, repo?: string, seen?: string | null): Promise<SyncResult> =>
      ipcRenderer.invoke("git:commitPush", message, to, repo, seen),
    /** Every branch of the remotes (`origin/main`), as last fetched. */
    remoteBranches: (repo?: string): Promise<string[]> =>
      ipcRenderer.invoke("git:remoteBranches", repo),
    /** Opens a pull request of the branch checked out, already pushed, into `base`. */
    openBranchPull: (pull: NewPull, repo?: string): Promise<NewPullResult> =>
      ipcRenderer.invoke("git:openBranchPull", pull, repo),
    /** What a merge, a rebase, a cherry-pick or a revert left in conflict; null: none is unfinished
     *  and nothing conflicts. */
    conflicts: (repo?: string, chat?: string): Promise<ConflictState | null> =>
      ipcRenderer.invoke("git:conflicts", repo, chat),
    /** Both sides of each conflict of one of its files. */
    conflictedFile: (path: string, repo?: string, chat?: string): Promise<ConflictedFileResult> =>
      ipcRenderer.invoke("git:conflictedFile", path, repo, chat),
    /** Writes `result` in the place of a conflict (null: both sides again); refused when its
     *  sides are not `seen` any more. */
    chooseConflict: (
      path: string,
      index: number,
      result: string | null,
      seen: { yours: string; theirs: string },
      repo?: string,
      chat?: string,
    ): Promise<SyncResult> =>
      ipcRenderer.invoke("git:chooseConflict", path, index, result, seen, repo, chat),
    /** Takes a whole file from one side, and marks it resolved. */
    keepSide: (path: string, side: WhichSide, repo?: string, chat?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:keepSide", path, side, repo, chat),
    /** Marks a file resolved: it is staged. */
    resolveFile: (path: string, repo?: string, chat?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:resolveFile", path, repo, chat),
    /** Puts the files' conflicts back as Git made them. */
    reopenConflicts: (paths: string[], repo?: string, chat?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:reopenConflicts", paths, repo, chat),
    /** Commits the merge, or goes on with the rebase. */
    finishMerge: (repo?: string, chat?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:finishMerge", repo, chat),
    /** Puts everything back as it was before the merge or the rebase. */
    abortMerge: (repo?: string, chat?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:abortMerge", repo, chat),
    /** The local branches and those only a remote has; null without Git. */
    branches: (repo?: string): Promise<BranchList | null> =>
      ipcRenderer.invoke("git:branches", repo),
    /** Checks out one of `branches` with your uncommitted changes; refused, with nothing changed,
     *  when they conflict there, and always in a chat's worktree. */
    switchBranch: (name: string, repo?: string, chat?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:switchBranch", name, repo, chat),
    /** A new branch from a branch or a commit, else from the commit checked out, switched to. The
     *  same in each of `repos`, in a folder that holds several. */
    createBranch: (name: string, from?: string, repos?: string[]): Promise<SyncResult> =>
      ipcRenderer.invoke("git:createBranch", name, from, repos),
    renameBranch: (name: string, to: string, repo?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:renameBranch", name, to, repo),
    /** How many commits a delete of the branch would lose; null when there is no such branch. */
    onlyOnBranch: (name: string, repo?: string): Promise<number | null> =>
      ipcRenderer.invoke("git:onlyOnBranch", name, repo),
    /** Deletes a local branch whose last commit is still `head`. */
    deleteBranch: (name: string, head: string, repo?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:deleteBranch", name, head, repo),
    /** Shows in the Finder the worktree a chat's branch is checked out in. */
    showWorktree: (branch: string, repo?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:showWorktree", branch, repo),
    /** Puts every uncommitted change in a stash, new files too. */
    stash: (repo?: string): Promise<SyncResult> => ipcRenderer.invoke("git:stash", repo),
    /** Puts back one of `source`'s stashes, by its hash, and keeps it. */
    applyStash: (hash: string, repo?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:applyStash", hash, repo),
    dropStash: (hash: string, repo?: string): Promise<SyncResult> =>
      ipcRenderer.invoke("git:dropStash", hash, repo),
    /** The project's open pull requests, or why they can't be read (no remote, no sign-in).
     *  `fresh`: the host is asked now, as one was just opened. */
    pulls: (project: string, repo?: string, fresh?: boolean): Promise<PullsResult> =>
      ipcRenderer.invoke("git:pulls", project, repo, fresh),
    /** The checks of the pushed branches that no open pull request is from, by name. */
    branchChecks: (project: string, repo?: string): Promise<BranchChecks> =>
      ipcRenderer.invoke("git:branchChecks", project, repo),
    /** The project's open pull requests that wait for the user's review, or why not. */
    reviewRequests: (project: string, repo?: string): Promise<ReviewRequestsResult> =>
      ipcRenderer.invoke("git:reviewRequests", project, repo),
    /** Fetch the pull request's head and start the read-only review team on it. */
    startReview: (project: string, number: number, repo?: string): Promise<StartReviewResult> =>
      ipcRenderer.invoke("git:startReview", project, number, repo),
    /** Fetch the pull request's head into a local branch, for a chat to start from. */
    openPull: (project: string, number: number, repo?: string): Promise<PullChatResult> =>
      ipcRenderer.invoke("git:openPull", project, number, repo),
    /** The draft review of the agent's review task, once its lead has answered. */
    reviewDraft: (agentId: string): Promise<ReviewDraftResult> =>
      ipcRenderer.invoke("git:reviewDraft", agentId),
    /** Post the review the user edited and confirmed, to the review task's pull request. */
    submitReview: (agentId: string, review: ReviewSubmission): Promise<SubmitReviewResult> =>
      ipcRenderer.invoke("git:submitReview", agentId, review),
    /** The pull request of the agent's task branch, or why it can't be read. In a folder of
     *  several repositories, here and below, `repo` names the one it is in. */
    pull: (agentId: string, repo?: string): Promise<PullViewResult> =>
      ipcRenderer.invoke("git:pull", agentId, repo),
    /** The end of the log of one of that pull request's checks. */
    checkLog: (agentId: string, checkId: string, repo?: string): Promise<CheckLogResult> =>
      ipcRenderer.invoke("git:checkLog", agentId, checkId, repo),
    /** Post the user's answer to a thread or comment of that pull request, as them. */
    reply: (agentId: string, threadId: string, body: string, repo?: string): Promise<PostResult> =>
      ipcRenderer.invoke("git:reply", agentId, threadId, body, repo),
    /** Merge it on its host, as the user, at the head they saw; a refusal says why. */
    merge: (agentId: string, headSha: string, repo?: string): Promise<PostResult> =>
      ipcRenderer.invoke("git:merge", agentId, headSha, repo),
    /** Resolve one of its review threads. */
    resolve: (agentId: string, threadId: string, repo?: string): Promise<PostResult> =>
      ipcRenderer.invoke("git:resolve", agentId, threadId, repo),
    /** Write the `index`th suggestion of a comment of that pull request into the task's
     *  worktree, uncommitted; a refusal says why. */
    applySuggestion: (
      agentId: string,
      threadId: string,
      commentId: string,
      index: number,
      repo?: string,
    ): Promise<PostResult> =>
      ipcRenderer.invoke("git:applySuggestion", agentId, threadId, commentId, index, repo),
    /** The branches of the window's folder whose pull requests changed on the host. */
    onPullsChanged(callback: (branches: string[]) => void): () => void {
      const listener = (_event: IpcRendererEvent, branches: string[]) => callback(branches);
      ipcRenderer.on("git:pullsChanged", listener);
      return () => ipcRenderer.removeListener("git:pullsChanged", listener);
    },
    /** Whether the host's rate limit delays those changes (src/main/pullSync.ts). */
    syncStatus: (): Promise<SyncStatus> => ipcRenderer.invoke("git:syncStatus"),
    onSyncStatus(callback: (status: SyncStatus) => void): () => void {
      const listener = (_event: IpcRendererEvent, status: SyncStatus) => callback(status);
      ipcRenderer.on("git:syncStatus", listener);
      return () => ipcRenderer.removeListener("git:syncStatus", listener);
    },
  },
  /** The issues of the window's folder, from every tracker that is on (src/main/trackers.ts). A
   *  thrown error says why not, in words for the user. */
  issues: {
    state: () => issues<TrackersState>("state"),
    /** The issues or their trackers' state changed: read `state` again. */
    onChange(callback: () => void): () => void {
      const listener = () => callback();
      ipcRenderer.on("issues:changed", listener);
      return () => ipcRenderer.removeListener("issues:changed", listener);
    },
    /** Read every tracker now rather than at its next turn. */
    refresh: () => issues<null>("refresh"),
    settings: () => issues<TrackerSettings>("settings"),
    /** `renamed`: columns renamed, [old, new]; their local issues go along. */
    saveSettings: (settings: TrackerSettings, renamed: [string, string][] = []) =>
      issues<null>("saveSettings", settings, renamed),
    /** The GitHub Project fields a status can come from. */
    projectFields: () => issues<ProjectField[]>("projectFields"),
    /** `repo`, here and below: the issue's `repo`, in a folder that holds repositories. */
    get: (source: TrackerKind, key: string, repo?: string) =>
      issues<TrackedIssue>("get", source, key, repo),
    comments: (source: TrackerKind, key: string, repo?: string) =>
      issues<Comment[]>("comments", source, key, repo),
    subIssues: (source: TrackerKind, key: string, repo?: string) =>
      issues<TrackedIssue[]>("subIssues", source, key, repo),
    create: (source: TrackerKind, issue: NewTrackedIssue, repo?: string) =>
      issues<TrackedIssue>("create", source, issue, repo),
    comment: (source: TrackerKind, key: string, body: string, repo?: string) =>
      issues<Comment>("comment", source, key, body, repo),
    /** Shows at once; the answer says whether the tracker has it yet. */
    setStatus: (source: TrackerKind, key: string, status: string, repo?: string) =>
      issues<ChangeOutcome>("setStatus", source, key, status, repo),
    /** The board's card goes to the column: its issue takes the status placed there. */
    moveTo: (source: TrackerKind, key: string, column: string, repo?: string) =>
      issues<ChangeOutcome>("moveTo", source, key, column, repo),
    /** The chat, by its lead's id, works on the issue. */
    link: (source: TrackerKind, key: string, chat: string, repo?: string) =>
      issues<null>("link", source, key, chat, repo),
    /** The Linear API key, kept encrypted for every folder: it can be saved or forgotten, never
     *  read back. Either signs Linear in again everywhere it is on. */
    hasLinearKey: () => issues<boolean>("hasLinearKey"),
    saveLinearKey: (key: string) => issues<null>("saveLinearKey", key),
    forgetLinearKey: () => issues<null>("forgetLinearKey"),
  },
  terminal: {
    /** The agent's live terminal, or a new shell in its worktree (always a new one with
     *  `another`); a thrown error says why not. */
    async open(agentId: string, another = false, repo: string | null = null): Promise<TerminalInfo> {
      const result: CallResult = await ipcRenderer.invoke("terminal:open", agentId, another, repo);
      if (!result.ok) throw new Error(result.error);
      return result.data as TerminalInfo;
    },
    /** Run the project's confirmed run commands in the agent's worktree, a terminal each; those
     *  that run already are left alone. */
    async run(agentId: string): Promise<void> {
      const result: CallResult = await ipcRenderer.invoke("terminal:run", agentId);
      if (!result.ok) throw new Error(result.error);
    },
    /** End a run command and start it again in the same terminal. */
    async restart(id: string): Promise<void> {
      const result: CallResult = await ipcRenderer.invoke("terminal:restart", id);
      if (!result.ok) throw new Error(result.error);
    },
    /** Take the agent's conversation over in a terminal (agentd holds its turns meanwhile);
     *  a thrown error says why not, such as a turn that is running. */
    async takeOver(agentId: string): Promise<TerminalInfo> {
      const result: CallResult = await ipcRenderer.invoke("terminal:takeover", agentId);
      if (!result.ok) throw new Error(result.error);
      return result.data as TerminalInfo;
    },
    /** End a take-over: its CLI ends, and the agent is handed back. */
    handBack: (id: string): Promise<void> => ipcRenderer.invoke("terminal:handback", id),
    list: (): Promise<TerminalInfo[]> => ipcRenderer.invoke("terminal:list"),
    /** The terminal's latest output, to show before what comes next. */
    attach: (id: string): Promise<string> => ipcRenderer.invoke("terminal:attach", id),
    write: (id: string, data: string): void => ipcRenderer.send("terminal:write", id, data),
    resize: (id: string, cols: number, rows: number): void =>
      ipcRenderer.send("terminal:resize", id, cols, rows),
    seen: (id: string): Promise<void> => ipcRenderer.invoke("terminal:seen", id),
    close: (id: string): Promise<void> => ipcRenderer.invoke("terminal:close", id),
    onData(callback: (id: string, chunk: string) => void): () => void {
      const listener = (_event: IpcRendererEvent, id: string, chunk: string) => callback(id, chunk);
      ipcRenderer.on("terminal:data", listener);
      return () => ipcRenderer.removeListener("terminal:data", listener);
    },
    onChanged(callback: (list: TerminalInfo[]) => void): () => void {
      const listener = (_event: IpcRendererEvent, list: TerminalInfo[]) => callback(list);
      ipcRenderer.on("terminal:changed", listener);
      return () => ipcRenderer.removeListener("terminal:changed", listener);
    },
  },
  /** Dictation (src/main/dictation.ts): the main process holds the engines, the Deepgram key
   *  and the stream; the page sends the microphone's PCM and hears the transcript back. */
  dictation: {
    /** The engine chosen and what each has: never the key itself. */
    setup: (): Promise<DictationSetup> => invoke("dictation:setup"),
    setEngine: (engine: Engine): Promise<void> => invoke("dictation:setEngine", engine),
    saveKey: (key: string): Promise<void> => invoke("dictation:saveKey", key),
    forgetKey: (): Promise<void> => invoke("dictation:forgetKey"),
    /** Downloads whisper.cpp's speech model; `onDownload` tells how far it has come. */
    downloadModel: (): Promise<void> => invoke("dictation:downloadModel"),
    onDownload(callback: (received: number, total: number) => void): () => void {
      const listener = (_event: IpcRendererEvent, received: number, total: number) =>
        callback(received, total);
      ipcRenderer.on("dictation:download", listener);
      return () => ipcRenderer.removeListener("dictation:download", listener);
    },
    /** A new dictation's id, once its engine hears, or why there is none; this window's last one
     *  ends. */
    start: (): Promise<Started> => invoke("dictation:start"),
    /** Ends this window's dictation without its last words, also one that still starts. */
    cancel: (): void => ipcRenderer.send("dictation:cancel"),
    /** Opens the pane of System Settings that puts `fix` right. */
    openSystem: (fix: Fix): Promise<void> => invoke("dictation:openSystem", fix),
    audio: (id: string, pcm: ArrayBuffer): void => ipcRenderer.send("dictation:audio", id, pcm),
    /** No more audio: the last words come, then `onEnded`. */
    stop: (id: string): void => ipcRenderer.send("dictation:stop", id),
    /** The whole transcript of dictation `id` so far, each time it changes. */
    onText(callback: (id: string, text: string) => void): () => void {
      const listener = (_event: IpcRendererEvent, id: string, text: string) => callback(id, text);
      ipcRenderer.on("dictation:text", listener);
      return () => ipcRenderer.removeListener("dictation:text", listener);
    },
    /** Dictation `id` ended: stopped (null), or why it failed. */
    onEnded(callback: (id: string, error: string | null) => void): () => void {
      const listener = (_event: IpcRendererEvent, id: string, error: string | null) =>
        callback(id, error);
      ipcRenderer.on("dictation:ended", listener);
      return () => ipcRenderer.removeListener("dictation:ended", listener);
    },
  },
  /** The diagrams' pages (src/main/diagrams.ts): the frame that shows one loads it by its address;
   *  each call throws why there is none. */
  diagram: {
    /** Has the page drawn where it isn't yet, so that the frame finds it. */
    prepare: (ref: DiagramRef): Promise<void> => invoke("diagram:prepare", ref),
    /** Opens the page in your browser. */
    open: (ref: DiagramRef): Promise<void> => invoke("diagram:open", ref),
    /** Asks where to save it; false when you cancelled. */
    export: (ref: DiagramRef, format: DiagramFormat, title: string, dark: boolean): Promise<boolean> =>
      invoke("diagram:export", ref, format, title, dark),
  },
  /** The browser preview's tabs, kept by the main process (src/main/previews.ts). Each call
   *  throws with the main process's message when it fails: a URL it won't open, say. */
  preview: {
    list: (): Promise<PreviewTab[]> => invoke("preview:list"),
    /** A new tab on the worktree's session, in front; its id. */
    open: (worktree: string, url?: string): Promise<string> =>
      invoke("preview:open", worktree, url),
    /** The Preview of a chat that is ready to test: its run commands and its page, once per
     *  change. Throws why the commands could not be run. */
    start: (chatId: string): Promise<void> => invoke("preview:start", chatId),
    navigate: (id: string, url: string): Promise<void> => invoke("preview:navigate", id, url),
    back: (id: string): Promise<void> => invoke("preview:back", id),
    forward: (id: string): Promise<void> => invoke("preview:forward", id),
    reload: (id: string): Promise<void> => invoke("preview:reload", id),
    select: (id: string): Promise<void> => invoke("preview:select", id),
    close: (id: string): Promise<void> => invoke("preview:close", id),
    /** Lets you point at an element of the tab in front: the one you click, described, or null
     *  when you stop first. What it says of the element comes from the page: show it as text. */
    pick: (id: string): Promise<PickedElement | null> => invoke("preview:pick", id),
    /** What the tab in front shows now, to draw while the window covers its page. */
    still: (id: string): Promise<Still | null> => invoke("preview:still", id),
    /** The same page laid out for another `area` while it stays off the window, and where its
     *  picked element went; null when the page was placed or changed meanwhile. */
    redraw: (id: string, area: Rect, device: Size | null): Promise<Redrawn | null> =>
      invoke("preview:redraw", id, area, device),
    cancelPick: (): Promise<void> => invoke("preview:cancelPick"),
    /** What the tab's page has logged and fetched: text, to be shown as text. */
    log: (id: string): Promise<PreviewLog> => invoke("preview:log", id),
    clearLog: (id: string): Promise<void> => invoke("preview:clearLog", id),
    /** Lets the agent use the tab through its browser tools, or stops letting it. */
    share: (id: string, agent: string): Promise<void> => invoke("preview:share", id, agent),
    unshare: (id: string, agent: string): Promise<void> => invoke("preview:unshare", id, agent),
    /** Shows the active tab over `area` (window coordinates), at `device`'s size or filling it. */
    place: (area: Rect, device: Size | null): Promise<void> =>
      invoke("preview:place", area, device),
    /** Takes the preview off the window until the next `place`. */
    hide: (): Promise<void> => invoke("preview:hide"),
    /** Opens a page of this machine's (a chat's server) in your browser; any other is refused. */
    external: (url: string): Promise<void> => invoke("preview:external", url),
    onTabs(callback: (tabs: PreviewTab[]) => void): () => void {
      const listener = (_event: IpcRendererEvent, tabs: PreviewTab[]) => callback(tabs);
      ipcRenderer.on("preview:tabs", listener);
      return () => ipcRenderer.removeListener("preview:tabs", listener);
    },
    /** The ids of the tabs whose logs changed, a few times a second at most. */
    onLogged(callback: (ids: string[]) => void): () => void {
      const listener = (_event: IpcRendererEvent, ids: string[]) => callback(ids);
      ipcRenderer.on("preview:logged", listener);
      return () => ipcRenderer.removeListener("preview:logged", listener);
    },
  },
};

export type OpenfleetApi = typeof api;

contextBridge.exposeInMainWorld("openfleet", api);
