// Columns and statuses (ADR 0015): the board's columns, which you name, order, add and remove,
// and the column of each status of each source. A local issue's statuses are the columns
// themselves, so a renamed column takes its local issues along. Nothing is saved until Save.

import { type FormEvent, useEffect, useState } from "react";

import type { TrackersState, TrackerSettings } from "../../main/trackers";
import { problem } from "../chats/api";
import { Button, IconButton } from "../design/Button";
import { Dialog } from "../design/Dialog";
import {
  type ColumnDraft,
  columnsProblem,
  draftsOf,
  type Placed,
  renamedColumns,
  statusRows,
  withColumns,
} from "./board";
import { SOURCE_NAMES } from "./issues";

/** The sources whose statuses are placed: a folder's GitHub repositories share theirs. */
function scopesOf(sources: TrackersState["sources"]) {
  const scopes = new Map<string, Pick<(typeof sources)[number], "source" | "scope"> & { statuses: string[] }>();
  for (const { source, scope, statuses, unmapped } of sources) {
    if (source === "local") continue;
    const before = scopes.get(scope)?.statuses ?? [];
    scopes.set(scope, { source, scope, statuses: [...before, ...statuses, ...unmapped] });
  }
  return [...scopes.values()];
}

export function BoardColumns({
  sources,
  onClose,
}: {
  sources: TrackersState["sources"];
  onClose(): void;
}) {
  const [settings, setSettings] = useState<TrackerSettings | null>(null);
  const [drafts, setDrafts] = useState<ColumnDraft[]>([]);
  const [placed, setPlaced] = useState<Placed>({});
  const [added, setAdded] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mapped = scopesOf(sources);

  useEffect(() => {
    let current = true;
    window.openfleet.issues
      .settings()
      .then((read) => {
        if (!current) return;
        const columns = draftsOf(read.columns);
        const idOf = (name: string | null) => columns.find((draft) => draft.was === name)?.id;
        setSettings(read);
        setDrafts(columns);
        setPlaced(
          Object.fromEntries(
            mapped.map((source) => [
              source.scope,
              Object.fromEntries(
                statusRows(read, source.scope, source.statuses).map(([status, column]) => [
                  status,
                  idOf(column) ?? null,
                ]),
              ),
            ]),
          ),
        );
      })
      .catch((failure: unknown) => current && setError(problem(failure)));
    return () => {
      current = false;
    };
    // Read once, when it opens: what the sources say later doesn't undo what you drafted.
  }, []);

  const change = (id: string, name: string) =>
    setDrafts((now) => now.map((draft) => (draft.id === id ? { ...draft, name } : draft)));

  const shift = (index: number, by: -1 | 1) =>
    setDrafts((now) => {
      const next = [...now];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });

  function remove(id: string) {
    setDrafts((now) => now.filter((draft) => draft.id !== id));
    setPlaced((now) =>
      Object.fromEntries(
        Object.entries(now).map(([scope, map]) => [
          scope,
          Object.fromEntries(
            Object.entries(map).map(([status, column]) => [status, column === id ? null : column]),
          ),
        ]),
      ),
    );
  }

  function add() {
    setDrafts((now) => [...now, { id: `new-${added}`, name: "", was: null }]);
    setAdded((count) => count + 1);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (settings === null) return;
    const wrong = columnsProblem(drafts);
    if (wrong !== null) return setError(wrong);
    setBusy(true);
    setError(null);
    try {
      await window.openfleet.issues.saveSettings(
        withColumns(settings, drafts, placed),
        renamedColumns(drafts),
      );
      onClose();
    } catch (failure) {
      setError(problem(failure));
      setBusy(false);
    }
  }

  return (
    <Dialog title="Columns and statuses" size="wide" onClose={onClose}>
      {settings === null ? (
        <p className="placeholder" role={error === null ? undefined : "alert"}>
          {error ?? "Reading the columns…"}
        </p>
      ) : (
        <form className="board-settings" aria-label="Columns and statuses" onSubmit={save}>
          <section aria-label="Columns">
            <h3>Columns</h3>
            <ol className="board-settings-columns">
              {drafts.map((draft, index) => (
                <li key={draft.id}>
                  <input
                    aria-label={`Column ${index + 1}`}
                    value={draft.name}
                    placeholder="Blocked on design"
                    onChange={(event) => change(draft.id, event.target.value)}
                  />
                  <IconButton
                    icon="back"
                    label={`Move ${draft.name || "the column"} left`}
                    disabled={index === 0}
                    onClick={() => shift(index, -1)}
                  />
                  <IconButton
                    icon="forward"
                    label={`Move ${draft.name || "the column"} right`}
                    disabled={index === drafts.length - 1}
                    onClick={() => shift(index, 1)}
                  />
                  <IconButton
                    icon="close"
                    label={`Remove ${draft.name || "the column"}`}
                    onClick={() => remove(draft.id)}
                  />
                </li>
              ))}
            </ol>
            <Button variant="ghost" onClick={add}>
              Add a column
            </Button>
            <p className="hint">Your own issues' statuses are these columns.</p>
          </section>
          {mapped.map((source) => (
            <section key={source.scope} aria-label={`${SOURCE_NAMES[source.source]} statuses`}>
              <h3>{SOURCE_NAMES[source.source]}</h3>
              {Object.keys(placed[source.scope] ?? {}).length === 0 ? (
                <p className="placeholder">No statuses read yet.</p>
              ) : (
                <dl className="board-settings-statuses">
                  {Object.entries(placed[source.scope] ?? {}).map(([status, column]) => (
                    <div key={status}>
                      <dt>{status}</dt>
                      <dd>
                        <select
                          aria-label={`Column of ${status}`}
                          value={column ?? ""}
                          onChange={(event) =>
                            setPlaced((now) => ({
                              ...now,
                              [source.scope]: {
                                ...now[source.scope],
                                [status]: event.target.value || null,
                              },
                            }))
                          }
                        >
                          <option value="">Unmapped</option>
                          {drafts.map((draft) => (
                            <option key={draft.id} value={draft.id}>
                              {draft.name || "(no name yet)"}
                            </option>
                          ))}
                        </select>
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </section>
          ))}
          {error !== null && (
            <p className="source-error" role="alert">
              {error}
            </p>
          )}
          <div className="issue-actions">
            <Button variant="primary" type="submit" disabled={busy}>
              Save
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
