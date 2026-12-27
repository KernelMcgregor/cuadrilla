// The Changes tab while something is not committed and no agent of the chat is at work, as
// docs/design/34-commit-choose.png draws it: a tick for each file and each hunk, and the message
// and button of the commit under the list (uncommitted.ts).

import { useEffect, useRef } from "react";

import { type DiffLine, splitDiff } from "../../main/diff";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { mac } from "../palette/keys";
import { Lines, Meta, type Send } from "./parts";
import type { Hunk, Uncommitted, UncommittedFile } from "./uncommitted";

/** `some`: part of it is ticked. It is drawn as ticked, and read out as mixed. */
function Tick({
  label,
  state,
  disabled,
  onToggle,
}: {
  label: string;
  state: "all" | "some" | "none";
  disabled: boolean;
  onToggle(): void;
}) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = state === "some";
  });
  return (
    <input
      ref={box}
      type="checkbox"
      aria-label={label}
      checked={state !== "none"}
      disabled={disabled}
      onChange={onToggle}
    />
  );
}

/** The files to choose from, per repository. */
export function CommitRows({
  of,
  path,
  onPick,
}: {
  of: Uncommitted;
  /** The file whose hunks are on screen. */
  path: string | null;
  onPick(path: string): void;
}) {
  return of.list?.repos.map((repo) => {
    const title = repo.name ?? "Not committed";
    return (
      <section key={title} aria-label={title}>
        <h3>{title}</h3>
        <ul className="ui-list" aria-label={title}>
          {repo.files.map((file) => {
            const { file: state } = of.ticksOf(file);
            const name = repo.name === null ? file.path : file.path.slice(repo.name.length + 1);
            return (
              <li key={file.path} className="commit-row" data-off={state === "none" || undefined}>
                <Tick
                  label={`Commit ${name}`}
                  state={state}
                  disabled={of.busy}
                  onToggle={() => of.toggle(file)}
                />
                <button
                  type="button"
                  className="ui-list-row"
                  title={name}
                  aria-current={file.path === path ? "true" : undefined}
                  onClick={() => onPick(file.path)}
                >
                  <span className="ui-list-text">
                    <span className="ui-list-title">{name}</span>
                  </span>
                  <span className="ui-list-meta">
                    {file.secret && <Badge>secret</Badge>}
                    <Meta file={file} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {repo.truncated && (
          <p className="placeholder">
            {repo.files.length === 0
              ? "Too many files to list these too."
              : `Only the first ${repo.files.length} files are listed.`}
          </p>
        )}
      </section>
    );
  });
}

/** "Commit", or in a folder of several repositories where it goes. */
function commitTo(repos: readonly (string | null)[], all: number): string {
  if (repos.length === 1 && repos[0] !== null) return `Commit to ${repos[0]}`;
  if (repos.length < 2) return "Commit";
  return repos.length === 2 && all === 2 ? "Commit to both repos" : `Commit to ${repos.length} repos`;
}

/** How much is ticked, the message, and Commit. */
export function CommitForm({ of }: { of: Uncommitted }) {
  const repos = of.list?.repos ?? [];
  const files = repos.flatMap((repo) => repo.files);
  const on = (file: UncommittedFile) => of.ticksOf(file).file !== "none";
  const into = repos.filter((repo) => repo.files.some(on)).map((repo) => repo.name);
  const { subject, body } = of.message;
  return (
    <form
      className="commit-form"
      aria-label="Commit"
      onSubmit={(event) => {
        event.preventDefault();
        if (of.ready && !of.busy) of.commit();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !(mac() ? event.metaKey : event.ctrlKey)) return;
        event.preventDefault();
        event.currentTarget.requestSubmit();
      }}
    >
      <p>
        {files.filter(on).length} of {files.length} {files.length === 1 ? "file" : "files"}
        {repos.length > 1 && ` · ${repos.length} repos`}
      </p>
      {of.error !== null && (
        <p className="error" role="alert">
          {of.error}
        </p>
      )}
      <div className="commit-message">
        <input
          aria-label="Commit message"
          placeholder="Message"
          value={subject}
          disabled={of.busy}
          onChange={(event) => of.setMessage({ subject: event.target.value, body })}
        />
        <textarea
          aria-label="Commit description"
          placeholder="Description"
          rows={1}
          value={body}
          disabled={of.busy}
          onChange={(event) => of.setMessage({ subject, body: event.target.value })}
        />
      </div>
      <Button type="submit" variant="primary" disabled={!of.ready || of.busy}>
        {commitTo(into, repos.length)}
      </Button>
    </form>
  );
}

/** A hunk's lines with their numbers. */
function linesOf({ header, lines }: Hunk): DiffLine[] {
  const [file] = splitDiff(["diff --git a/x b/x", header, ...lines].join("\n"));
  return file.lines.filter((line) => line.kind !== "hunk");
}

/** The file's hunks, each with its tick. */
export function Hunks({
  of,
  file,
  send,
  split,
}: {
  of: Uncommitted;
  file: UncommittedFile;
  send: Send;
  split: boolean;
}) {
  const { read, error } = of.hunksOf(file.path);
  if (error !== undefined) {
    return (
      <p className="pane-state" role="alert" data-failed>
        {error}
      </p>
    );
  }
  if (read === undefined) return <p className="pane-state">Reading the diff…</p>;
  if (read.binary) return <p className="pane-state">A binary file.</p>;
  if (read.tooLarge) return <p className="pane-state">Too large to show.</p>;
  if (read.hunks.length === 0) return <p className="pane-state">No changes to its lines.</p>;
  const { ticks } = of.ticksOf(file);
  return (
    <>
      {read.hunks.map((hunk, index) => {
        const label = `Hunk ${index + 1} of ${read.hunks.length}`;
        return (
          <section
            key={index}
            className="commit-hunk"
            aria-label={label}
            data-off={ticks[index] ? undefined : true}
          >
            <header>
              <Tick
                label={`Commit hunk ${index + 1}`}
                state={ticks[index] ? "all" : "none"}
                disabled={of.busy}
                onToggle={() => of.toggleHunk(file, index)}
              />
              <code>{/^@@.*?@@/.exec(hunk.header)?.[0] ?? hunk.header}</code>
            </header>
            <Lines label={label} path={file.path} lines={linesOf(hunk)} send={send} split={split} />
          </section>
        );
      })}
      {read.truncated && <p className="placeholder">The diff is cut short here.</p>}
    </>
  );
}
