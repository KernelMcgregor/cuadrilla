// A commit of the graph, opened under its row: its whole message, its hash, author, date and refs,
// whether it is to push or to pull, and the files it changed, each of which opens its diff.

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { CommitDetails, CommitFile } from "../../main/commit";
import type { GraphCommit } from "../../main/git";
import { Counts } from "../design/Counts";
import { Icon } from "../design/Icon";
import { KIND, LETTER, SHOWN, split } from "../source/Changes";

const SYNC = { outgoing: "To push", incoming: "To pull" } as const;

/** The commits read so far: one never changes, so it is read once. */
export type Known = Map<string, CommitDetails>;

/** Must be keyed by the commit. */
export function Details({
  commit,
  author,
  repo,
  known,
  returned,
  onPick,
}: {
  commit: GraphCommit;
  author: string;
  repo?: string;
  known: Known;
  /** The file whose diff was just closed: it gets the focus back. */
  returned: string | null;
  onPick(file: CommitFile, details: CommitDetails): void;
}) {
  // Undefined while it is read, null when it can't be.
  const [details, setDetails] = useState<CommitDetails | null | undefined>(known.get(commit.hash));
  useEffect(() => {
    if (known.has(commit.hash)) return;
    let gone = false;
    window.openfleet.git
      .commitDetails(commit.hash, repo)
      .catch(() => null)
      .then((read) => {
        if (read !== null) known.set(commit.hash, read);
        if (!gone) setDetails(read);
      });
    return () => {
      gone = true;
    };
  }, [commit.hash, repo, known]);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => back.current?.focus(), []);

  if (details === undefined) return <p className="quiet">Reading the commit…</p>;
  if (details === null) {
    return (
      <p className="source-error" role="alert">
        This commit can&rsquo;t be read.
      </p>
    );
  }
  const { files } = details;
  return (
    <>
      <p className="whole">{details.message}</p>
      <p className="about">
        <code>{commit.hash}</code>
        <span>{author}</span>
        <span>{new Date(commit.committerDate).toLocaleString()}</span>
        {commit.sync !== null && <span>{SYNC[commit.sync]}</span>}
        {commit.refs.map(({ kind, name }) => (
          <span key={`${kind}:${name}`} className="ref">
            {name}
          </span>
        ))}
      </p>
      {files.length === 0 ? (
        <p className="quiet">No files changed.</p>
      ) : (
        <ul className="files" aria-label="Files changed">
          {files.slice(0, SHOWN).map((file) => {
            const { path, from, kind, added, removed } = file;
            const [name, folder] = split(path);
            return (
              <li key={path} className="change" data-kind={kind}>
                <button
                  type="button"
                  className="change-open"
                  title={from === null ? path : `${from} → ${path}`}
                  ref={path === returned ? back : undefined}
                  onClick={() => onPick(file, details)}
                >
                  <Icon name="document" size="sm" />
                  <span className="name">{name}</span>
                  <span className="folder">{folder}</span>
                </button>
                {added !== null && removed !== null && <Counts added={added} removed={removed} />}
                <span className="kind" role="img" title={KIND[kind]} aria-label={KIND[kind]}>
                  {LETTER[kind]}
                </span>
              </li>
            );
          })}
          {files.length > SHOWN && <li className="quiet">and {files.length - SHOWN} more</li>}
        </ul>
      )}
    </>
  );
}
