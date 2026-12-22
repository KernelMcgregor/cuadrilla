// The Memory panel: the user memory, and a project's project and private memory, as cards from
// agentd's `/api/memory`, with the stale and conflict flags. An entry is edited in its card,
// marked still valid, or deleted after a confirmation; each write reads the listing again.

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { useLiveState } from "../tasks/useLiveState";
import {
  asEntries,
  memoryPath,
  TYPES,
  type MemoryEntry,
  type MemoryFilters,
  type MemoryScope,
} from "./memory";

const FLAGS: Record<string, [string, string]> = {
  stale: ["Stale", "Not validated for more than 90 days"],
  conflict: ["Conflict", "Another entry has the same title but a different body"],
};

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

/** The filters that show one entry, or none. */
const filtersFor = (show?: { project: string; title: string }): MemoryFilters => ({
  project: show?.project ?? "",
  scope: "",
  type: "",
  q: show?.title ?? "",
  all: false,
});

/** `show`: the entry to show, by its title; a new object shows it again. */
export function MemoryPanel({ show }: { show?: { project: string; title: string } }) {
  const { state, running, starts } = useLiveState();
  const [filters, setFilters] = useState<MemoryFilters>(() => filtersFor(show));
  const [shown, setShown] = useState(show);
  if (show !== shown) {
    setShown(show);
    setFilters(filtersFor(show));
  }
  const [entries, setEntries] = useState<MemoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const read = useCallback(async () => {
    // Only the last read counts: an earlier one may answer after it.
    const ticket = ++latest.current;
    try {
      const next = asEntries(await window.openfleet.agentd.call("GET", memoryPath(filters)));
      if (ticket !== latest.current) return;
      setEntries(next ?? []);
      setError(null);
    } catch (failure) {
      if (ticket === latest.current) setError(message(failure));
    }
  }, [filters]);

  useEffect(() => {
    void read();
  }, [read, starts]);

  const change = (fields: Partial<MemoryFilters>) => setFilters((now) => ({ ...now, ...fields }));
  const projects = state?.projects.map((project) => project.name) ?? [];
  const scopes: MemoryScope[] = filters.project ? ["user", "project", "learned", "private"] : ["user"];

  return (
    <div className="memory" data-stale={!running}>
      {!running && <p className="stale">The service is not running; this may be out of date.</p>}
      <div className="memory-filters" role="group" aria-label="Filter memory">
        <label>
          Project
          <select
            value={filters.project}
            onChange={(event) => {
              const project = event.target.value;
              // Every other scope needs a project.
              change(project ? { project } : { project, scope: filters.scope === "user" ? "user" : "" });
            }}
          >
            <option value="">User memory only</option>
            {projects.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Scope
          <select
            value={filters.scope}
            onChange={(event) => change({ scope: event.target.value as MemoryFilters["scope"] })}
          >
            <option value="">All</option>
            {scopes.map((scope) => (
              <option key={scope} value={scope}>
                {scope}
              </option>
            ))}
          </select>
        </label>
        <label>
          Type
          <select value={filters.type} onChange={(event) => change({ type: event.target.value })}>
            <option value="">All</option>
            {TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </label>
        <label>
          Search
          <input
            type="search"
            value={filters.q}
            onChange={(event) => change({ q: event.target.value })}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={filters.all}
            onChange={(event) => change({ all: event.target.checked })}
          />
          Show inactive
        </label>
        <button type="button" onClick={() => void read()}>
          Refresh
        </button>
      </div>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {entries === null ? (
        error === null && <p className="placeholder">Reading memory…</p>
      ) : entries.length === 0 ? (
        <p className="placeholder">No memory entries.</p>
      ) : (
        <ul className="cards">
          {entries.map((entry) => (
            <li key={`${entry.scope}:${entry.id}`}>
              <MemoryCard entry={entry} project={filters.project || null} onChanged={read} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface CardProps {
  entry: MemoryEntry;
  project: string | null;
  onChanged(): Promise<void>;
}

function MemoryCard({ entry, project, onChanged }: CardProps) {
  const [mode, setMode] = useState<"show" | "edit" | "delete">("show");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const named = { project, scope: entry.scope, id: entry.id };

  async function write(action: "edit" | "validate" | "delete", extra = {}): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await window.openfleet.agentd.call("POST", `/api/memory/${action}`, { ...named, ...extra });
      await onChanged();
      return true;
    } catch (failure) {
      setError(message(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <article
      className="card"
      aria-label={entry.title}
      data-active={entry.active}
      data-flags={entry.flags.join(" ")}
    >
      <header>
        <h3>{entry.title}</h3>
        <Badge>{entry.type}</Badge>
        <Badge>{entry.scope}</Badge>
        {entry.flags.map((flag) => {
          const [label, title] = FLAGS[flag] ?? [flag, flag];
          return (
            <Badge key={flag} tone={flag === "conflict" ? "failed" : "waiting"} title={title}>
              {label}
            </Badge>
          );
        })}
      </header>
      {!entry.active && <p className="inactive">{inactive(entry)}</p>}
      {mode === "edit" ? (
        <EditForm
          entry={entry}
          busy={busy}
          onCancel={() => {
            setMode("show");
            setError(null);
          }}
          onSave={async (changes) => {
            if (await write("edit", { changes })) setMode("show");
          }}
        />
      ) : (
        <>
          <p className="body">{entry.body}</p>
          <dl>
            <dt>Source</dt>
            <dd>“{entry.source}”</dd>
            <dt>Origin</dt>
            <dd>{entry.origin}</dd>
            <dt>Validated</dt>
            <dd>{entry.last_validated}</dd>
            {entry.paths && (
              <>
                <dt>Paths</dt>
                <dd>
                  <code>{entry.paths}</code>
                </dd>
              </>
            )}
            {entry.expires && (
              <>
                <dt>Expires</dt>
                <dd>{entry.expires}</dd>
              </>
            )}
            <dt>File</dt>
            <dd>
              <code>
                {entry.file}#{entry.id}
              </code>
            </dd>
          </dl>
          {mode === "delete" ? (
            <div className="confirm" role="group" aria-label="Confirm the deletion">
              <span>Delete this entry? It cannot be undone.</span>
              <button type="button" disabled={busy} onClick={() => void write("delete")}>
                Delete for good
              </button>
              <button type="button" onClick={() => setMode("show")}>
                Keep
              </button>
            </div>
          ) : (
            <div className="actions">
              <button type="button" onClick={() => setMode("edit")}>
                Edit
              </button>
              {entry.active && (
                <button type="button" disabled={busy} onClick={() => void write("validate")}>
                  Still valid
                </button>
              )}
              <button type="button" onClick={() => setMode("delete")}>
                Delete
              </button>
            </div>
          )}
        </>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

function inactive(entry: MemoryEntry): string {
  if (entry.superseded_by) return `Superseded by ${entry.superseded_by}`;
  if (entry.expires) return `Expired on ${entry.expires}`;
  return "Inactive";
}

interface Changes {
  title: string;
  type: string;
  body: string;
  paths: string;
  expires: string;
}

interface EditProps {
  entry: MemoryEntry;
  busy: boolean;
  onCancel(): void;
  onSave(changes: Changes): Promise<void>;
}

function EditForm({ entry, busy, onCancel, onSave }: EditProps) {
  const [changes, setChanges] = useState<Changes>({
    title: entry.title,
    type: entry.type,
    body: entry.body,
    // "" clears these two (memory_edit).
    paths: entry.paths ?? "",
    expires: entry.expires ?? "",
  });
  const field = (name: keyof Changes) => ({
    value: changes[name],
    onChange: (event: { target: { value: string } }) =>
      setChanges((now) => ({ ...now, [name]: event.target.value })),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    void onSave(changes);
  }

  return (
    <form className="memory-edit" onSubmit={submit}>
      <label>
        Title
        <input {...field("title")} required />
      </label>
      <label>
        Type
        <select {...field("type")}>
          {TYPES.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
      </label>
      <label>
        Body
        <textarea {...field("body")} rows={4} required />
      </label>
      <label>
        Paths
        <input {...field("paths")} placeholder="apps/web/**" />
      </label>
      <label>
        Expires
        <input {...field("expires")} placeholder="YYYY-MM-DD" pattern="\d{4}-\d{2}-\d{2}" />
      </label>
      <div className="actions">
        <Button variant="primary" type="submit" disabled={busy}>
          Save
        </Button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
