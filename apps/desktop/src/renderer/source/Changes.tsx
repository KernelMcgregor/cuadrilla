// The uncommitted changes of a repository of your checkout, or of a chat's worktree of it, as
// docs/design/44-source-by-task.png draws them: what is staged, then the rest, new files among them,
// each file with its folder and a letter for what happened to it, and the chat that it came from
// when you applied it to the folder. While nothing is staged, the changes need no heading. A file staged and changed again since is in both. Stage, Unstage and Discard
// show on a row with the pointer or the focus on it; Discard asks first. A click on a file opens
// its diff (DiffView.tsx). Stash, in the heading, puts them all away (Stashes.tsx lists the stashes).
// Above them, while something is staged, the message of the commit, a subject and a body: ⌘Enter in
// either commits it.

import { type KeyboardEvent, useState } from "react";

import type { Side } from "../../main/fileDiff";
import type { Change, ChangeKind } from "../../main/source";
import { joinMessage, MessageBox, NO_MESSAGE } from "../changes/message";
import { Merging } from "../conflicts/Merging";
import { Button, IconButton } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { Icon } from "../design/Icon";
import { Rows } from "../design/List";
import { useDraft } from "../layout/drafts";
import { mac } from "../palette/keys";
import { at, type Doing, type Place, placeKey, type Run, type RunIn } from "./runs";

export const LETTER: Record<ChangeKind, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  copied: "C",
  untracked: "U",
  conflicted: "!",
};

export const KIND: Record<ChangeKind, string> = {
  modified: "Modified",
  added: "Added",
  deleted: "Deleted",
  renamed: "Renamed",
  copied: "Copied",
  untracked: "Untracked",
  conflicted: "Conflict",
};

const CHANGING: readonly Doing[] = ["changes", "commit", "stash"];

/** How many files a group shows; its heading's button takes them all. */
export const SHOWN = 500;

/** A path's last part and the folder it is in. A repository inside this one ends in a slash. */
export function split(path: string): [name: string, folder: string] {
  const at = path.replace(/\/$/, "").lastIndexOf("/");
  return at === -1 ? [path, ""] : [path.slice(at + 1), path.slice(0, at)];
}

/** A file open in the diff, and which of its changes: what is staged of it, or the rest. */
export interface Picked {
  path: string;
  side: Side;
}

export function Changes({
  place,
  changes,
  run,
  onRun,
  picked,
  onPick,
  onConflicts,
  from,
  working = false,
  onCommitTo,
}: {
  place: Place;
  changes: readonly Change[];
  run: Run;
  onRun: RunIn;
  picked: Picked | null;
  /** Opens a file's diff. */
  onPick(file: Picked): void;
  /** Opens the conflicts there: all of them, or those of one file. */
  onConflicts(path?: string): void;
  /** The title of the chat whose file it is, by its path; undefined for one of your own. */
  from?(path: string): string | undefined;
  /** An agent of the chat works there now. */
  working?: boolean;
  /** Goes to where your checkout's commit is pushed, or made on another branch. */
  onCommitTo?(): void;
}) {
  const [discarding, setDiscarding] = useState<Change | null>(null);
  const { busy, failed } = run;
  const git = window.openfleet.git;
  const key = placeKey(place);
  const act = (action: "stage" | "unstage", paths: string[]) =>
    void onRun(key, "changes", () => git[action](paths, ...at(place)));
  const isStaged = changes.some((change) => change.staged !== null);
  const group = (side: Side, title: string) => {
    const files = changes.filter((change) => change[side] !== null);
    if (files.length === 0) return null;
    const action = side === "staged" ? "unstage" : "stage";
    const label = side === "staged" ? "Unstage" : "Stage";
    const icon = side === "staged" ? "remove" : "add";
    // It takes both groups: in the heading of the changes, or of what is staged when that is all.
    // Not in a chat's worktree: its stash would be among yours, as they are the repository's.
    const stashes =
      place.chat === undefined &&
      (side === "unstaged" || changes.every((change) => change.unstaged === null));
    return (
      <section className="source-list source-files" data-bare={!isStaged} aria-label={title}>
        <header>
          <h3>{title}</h3>
          {stashes && (
            <IconButton
              icon="stash"
              label="Stash all changes"
              disabled={busy !== null}
              onClick={() => void onRun(key, "stash", () => git.stash(place.repo))}
            />
          )}
          <IconButton
            icon={icon}
            label={`${label} all`}
            disabled={busy !== null || files.every((change) => change[side] === "conflicted")}
            onClick={() =>
              act(action, files.filter((change) => change[side] !== "conflicted").map((change) => change.path))
            }
          />
        </header>
        <Rows>
          {files.slice(0, SHOWN).map((change) => {
            const { path, from: was } = change;
            const kind = change[side]!;
            const [name, inside] = split(path);
            const folder = [place.repo, inside].filter(Boolean).join("/");
            const whole = was !== null && side === "staged" ? `${was} → ${path}` : path;
            const chat = from?.(path);
            return (
              <li key={path} className="change" data-kind={kind} data-from={chat !== undefined}>
                <button
                  type="button"
                  className="change-open"
                  title={whole}
                  aria-current={(picked?.path === path && picked.side === side) || undefined}
                  onClick={() => (kind === "conflicted" ? onConflicts(path) : onPick({ path, side }))}
                >
                  <Icon name="document" size="sm" />
                  <span className="name">{name}</span>
                  <span className="folder">{folder}</span>
                  {chat !== undefined && (
                    <span className="from" title={`from ${chat}`}>{`from ${chat}`}</span>
                  )}
                </button>
                <span className="change-actions">
                  {side === "unstaged" && kind !== "conflicted" && (
                    <IconButton
                      icon="undo"
                      label={`Discard changes to ${path}`}
                      disabled={busy !== null}
                      onClick={() => setDiscarding(change)}
                    />
                  )}
                  {/* One in conflict is staged once it is resolved, which its view knows. */}
                  {kind !== "conflicted" && (
                    <IconButton
                      icon={icon}
                      label={`${label} ${path}`}
                      disabled={busy !== null}
                      onClick={() => act(action, [path])}
                    />
                  )}
                </span>
                <span className="kind" role="img" title={KIND[kind]} aria-label={KIND[kind]}>
                  {LETTER[kind]}
                </span>
              </li>
            );
          })}
          {files.length > SHOWN && (
            <li className="placeholder">and {files.length - SHOWN} more</li>
          )}
        </Rows>
      </section>
    );
  };

  return (
    <>
      <Merging key={key} place={place} working={working} onOpen={() => onConflicts()} />
      {isStaged && <Message place={place} busy={busy !== null} onRun={onRun} />}
      {isStaged && onCommitTo !== undefined && (
        <Button className="source-commit-to" variant="ghost" onClick={onCommitTo}>
          Push it, or commit to another branch…
        </Button>
      )}
      {isStaged && place.chat !== undefined && (
        <p className="source-line placeholder">
          {working
            ? "Commits to the chat’s branch. It can’t be switched while its agents work here."
            : "Commits to the chat’s branch, where its worktree stays."}
        </p>
      )}
      {failed !== null && CHANGING.includes(failed.doing) && (
        <p className="source-error" role="alert">
          {failed.error}
        </p>
      )}
      {group("staged", "Staged")}
      {group("unstaged", "Changes")}
      {discarding !== null && (
        <Discard
          change={discarding}
          working={working}
          onClose={() => setDiscarding(null)}
          onDiscard={() => {
            setDiscarding(null);
            void onRun(key, "changes", () => git.discard(discarding.path, ...at(place)));
          }}
        />
      )}
    </>
  );
}

function Message({ place, busy, onRun }: { place: Place; busy: boolean; onRun: RunIn }) {
  const [message, setMessage] = useDraft(`commit:${placeKey(place)}`, NO_MESSAGE);
  const commit = async (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(mac() ? event.metaKey : event.ctrlKey)) return;
    event.preventDefault();
    if (busy) return;
    const sent = message;
    const done = await onRun(placeKey(place), "commit", () =>
      window.openfleet.git.commit(joinMessage(sent), ...at(place)),
    );
    // What you wrote meanwhile is the next one's.
    if (done) setMessage((now) => (now === sent ? NO_MESSAGE : now));
  };
  return (
    <div className="source-message" onKeyDown={(event) => void commit(event)}>
      <MessageBox
        message={message}
        onChange={setMessage}
        placeholder={`Message (${mac() ? "⌘↵" : "Ctrl+Enter"} to commit)`}
      />
    </div>
  );
}

export function Discard({
  change,
  working,
  onClose,
  onDiscard,
}: {
  change: Change;
  working: boolean;
  onClose(): void;
  onDiscard(): void;
}) {
  const [name] = split(change.path);
  const isNew =
    change.unstaged === "untracked" || (change.unstaged === "added" && change.staged === null);
  return (
    <Dialog title={isNew ? `Delete ${name}?` : `Discard changes to ${name}?`} onClose={onClose}>
      <div className="source-discard">
        <p>
          {isNew
            ? "It is a new file. It moves to the Trash."
            : change.staged !== null
              ? "It goes back to what is staged. This can't be undone."
              : "It goes back to the last commit. This can't be undone."}
        </p>
        {working && <p>An agent of this chat is working there now.</p>}
        <div className="source-discard-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={onDiscard}>
            {isNew ? "Move to Trash" : "Discard"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
