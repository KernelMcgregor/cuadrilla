// The repository's stashes, in Source control's sidebar while there are any: each with the branch
// it was made on. Apply puts its changes back and keeps it; Drop asks first. Stash itself is in the
// heading of the changes (Changes.tsx).

import { useState } from "react";

import type { Stash } from "../../main/source";
import { Button, IconButton } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { Rows } from "../design/List";
import type { Run, RunIn } from "./runs";

export function Stashes({
  repo,
  stashes,
  run: { busy, failed },
  onRun,
}: {
  /** The repository's name, in a folder that holds several. */
  repo?: string;
  stashes: readonly Stash[];
  run: Run;
  onRun: RunIn;
}) {
  const [dropping, setDropping] = useState<Stash | null>(null);
  const git = window.openfleet.git;
  const error = failed?.doing === "stashes" ? failed.error : null;
  if (stashes.length === 0 && error === null) return null;
  return (
    <section className="source-list" aria-label="Stashes">
      <h3>Stashes</h3>
      {error !== null && (
        <p className="source-error" role="alert">
          {error}
        </p>
      )}
      <Rows>
        {stashes.map((stash) => {
          const { hash, message, branch, date } = stash;
          const when = new Date(date).toLocaleString();
          return (
            <li key={hash} className="with-actions">
              <div className="row" title={`${message} · ${when}`}>
                <span className="title">{message}</span>
                {branch !== null && <span className="fact">{branch}</span>}
              </div>
              <span className="row-actions">
                <IconButton
                  icon="restore"
                  label={`Apply ${message}`}
                  disabled={busy !== null}
                  onClick={() => void onRun(repo ?? "", "stashes", () => git.applyStash(hash, repo))}
                />
                <IconButton
                  icon="delete"
                  label={`Drop ${message}`}
                  disabled={busy !== null}
                  onClick={() => setDropping(stash)}
                />
              </span>
            </li>
          );
        })}
      </Rows>
      {dropping !== null && (
        <Dialog title="Drop this stash?" onClose={() => setDropping(null)}>
          <div className="source-discard">
            <p>
              The changes in &ldquo;{dropping.message}&rdquo; are lost. This can&rsquo;t be undone.
            </p>
            <div className="source-discard-actions">
              <Button onClick={() => setDropping(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() => {
                  setDropping(null);
                  void onRun(repo ?? "", "stashes", () => git.dropStash(dropping.hash, repo));
                }}
              >
                Drop
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  );
}
