// A repository's uncommitted changes, as docs/design/29-source-two-repos.png draws them: what is
// staged, then the rest, new files among them, each file with its folder and a letter for what
// happened to it. A file staged and changed again since is in both. Stage, Unstage and Discard
// show on a row with the pointer or the focus on it; Discard asks first. A click on a file opens
// its diff (DiffView.tsx). Stash, in the heading, puts them all away (Stashes.tsx lists the stashes).
// Above them, the message of the commit, a subject and a body: ⌘Enter in either commits what is
// staged.

import { type KeyboardEvent, useState } from "react";

import type { Side } from "../../main/fileDiff";
import type { Change, ChangeKind } from "../../main/source";
import { joinMessage, MessageBox, NO_MESSAGE } from "../changes/message";
import { Button, IconButton } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { Icon } from "../design/Icon";
import { Rows } from "../design/List";
import { useDraft } from "../layout/drafts";
import { mac } from "../palette/keys";
import type { Doing, Run, RunIn } from "./runs";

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
  repo,
  changes,
  run,
  onRun,
  picked,
  onPick,
  commits = true,
}: {
  /** The repository's name, in a folder that holds several. */
  repo?: string;
  changes: Change[];
  run: Run;
  onRun: RunIn;
  picked: Picked | null;
  /** Opens a file's diff. */
  onPick(file: Picked): void;
  /** With the box for a commit's message. */
  commits?: boolean;
}) {
  const [discarding, setDiscarding] = useState<Change | null>(null);
  const { busy, failed } = run;
  const git = window.openfleet.git;
  const act = (action: "stage" | "unstage", paths: string[]) =>
    void onRun(repo ?? "", "changes", () => git[action](paths, repo));
  const group = (side: Side, title: string) => {
    const files = changes.filter((change) => change[side] !== null);
    if (files.length === 0) return null;
    const action = side === "staged" ? "unstage" : "stage";
    const label = side === "staged" ? "Unstage" : "Stage";
    const icon = side === "staged" ? "remove" : "add";
    // It takes both groups: in the heading of the changes, or of what is staged when that is all.
    const stashes = side === "unstaged" || changes.every((change) => change.unstaged === null);
    return (
      <section className="source-list source-files" aria-label={title}>
        <header>
          <h3>{title}</h3>
          {stashes && (
            <IconButton
              icon="stash"
              label="Stash all changes"
              disabled={busy !== null}
              onClick={() => void onRun(repo ?? "", "stash", () => git.stash(repo))}
            />
          )}
          <IconButton
            icon={icon}
            label={`${label} all`}
            disabled={busy !== null}
            onClick={() => act(action, files.map((change) => change.path))}
          />
        </header>
        <Rows>
          {files.slice(0, SHOWN).map((change) => {
            const { path, from } = change;
            const kind = change[side]!;
            const [name, folder] = split(path);
            const whole = from !== null && side === "staged" ? `${from} → ${path}` : path;
            return (
              <li key={path} className="change" data-kind={kind}>
                <button
                  type="button"
                  className="change-open"
                  title={whole}
                  aria-current={(picked?.path === path && picked.side === side) || undefined}
                  onClick={() => onPick({ path, side })}
                >
                  <Icon name="document" size="sm" />
                  <span className="name">{name}</span>
                  <span className="folder">{folder}</span>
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
                  <IconButton
                    icon={icon}
                    label={`${label} ${path}`}
                    disabled={busy !== null}
                    onClick={() => act(action, [path])}
                  />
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
      {commits && changes.length > 0 && <Message repo={repo} busy={busy !== null} onRun={onRun} />}
      {failed !== null && CHANGING.includes(failed.doing) && (
        <p className="source-error" role="alert">
          {failed.error}
        </p>
      )}
      {group("staged", "Staged")}
      {group("unstaged", "Changes")}
      {changes.length === 0 && (
        <section className="source-list" aria-label="Changes">
          <h3>Changes</h3>
          <p className="source-line">No uncommitted changes</p>
        </section>
      )}
      {discarding !== null && (
        <Discard
          change={discarding}
          onClose={() => setDiscarding(null)}
          onDiscard={() => {
            setDiscarding(null);
            void onRun(repo ?? "", "changes", () => git.discard(discarding.path, repo));
          }}
        />
      )}
    </>
  );
}

function Message({ repo, busy, onRun }: { repo?: string; busy: boolean; onRun: RunIn }) {
  const [message, setMessage] = useDraft(`commit:${repo ?? ""}`, NO_MESSAGE);
  const commit = async (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(mac() ? event.metaKey : event.ctrlKey)) return;
    event.preventDefault();
    if (busy) return;
    const sent = message;
    const done = await onRun(repo ?? "", "commit", () => window.openfleet.git.commit(joinMessage(sent), repo));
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

function Discard({
  change,
  onClose,
  onDiscard,
}: {
  change: Change;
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
