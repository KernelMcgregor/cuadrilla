// Columns and statuses (ADR 0015): a line per column of the board with the statuses placed in it.
// Clicking one opens it, to rename, move or remove the column and to pick its statuses. A local
// issue's statuses are the columns themselves, so a renamed column takes its local issues along.
// Each change is saved at once. The same panel lets agents write statuses to GitHub and Linear.

import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import type { TrackersState, TrackerSettings } from "../../main/trackers";
import { problem } from "../chats/api";
import { Button, IconButton } from "../design/Button";
import { Icon } from "../design/Icon";
import {
  nameProblem,
  placedIn,
  placeOf,
  scopesOf,
  type StatusScope,
  withoutColumn,
  withPlace,
  withRenamed,
  withShifted,
} from "./board";
import { SOURCE_NAMES } from "./issues";

export function BoardColumns({
  sources,
  onClose,
}: {
  sources: TrackersState["sources"];
  onClose(): void;
}) {
  const [settings, setSettings] = useState<TrackerSettings | null>(null);
  /** One per column, in their order: a column keeps its line, open or not, through a rename. */
  const [ids, setIds] = useState<number[]>([]);
  const nextId = useRef(0);
  /** The column opened, by its id. */
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  /** One save at a time, in the order made. */
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  /** How many saves failed: those made on top of a failed one are dropped with it. */
  const failures = useRef(0);
  const scopes = scopesOf(sources);
  // The hosts others see: their agents write only when you let them.
  const hosts = (["github", "linear"] as const).filter((kind) =>
    sources.some((source) => source.source === kind),
  );

  function show(read: TrackerSettings) {
    setSettings(read);
    setIds(read.columns.map(() => nextId.current++));
    setOpen(null);
  }

  useEffect(() => {
    let current = true;
    window.openfleet.issues
      .settings()
      .then((read) => current && show(read))
      .catch((failure: unknown) => current && setError(problem(failure)));
    const opener = document.activeElement;
    panel.current?.focus();
    return () => {
      current = false;
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  /** Closes it, and keeps a name being typed, as leaving its field does. Escape drops it. */
  function close() {
    const { activeElement } = document;
    if (activeElement instanceof HTMLInputElement) activeElement.blur();
    onClose();
  }

  // A click elsewhere closes it, as a menu.
  useEffect(() => {
    const away = (event: PointerEvent) => {
      const at = event.target as Element;
      if (panel.current?.contains(at) || at.closest("[data-opens-columns]")) return;
      close();
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  });

  function save(next: TrackerSettings, renamed: [was: string, now: string][] = []) {
    setSettings(next);
    setError(null);
    const before = failures.current;
    const work = async () => {
      if (failures.current !== before) return;
      try {
        await window.openfleet.issues.saveSettings(next, renamed);
      } catch (failure) {
        failures.current += 1;
        setError(problem(failure));
        // As they still are.
        await window.openfleet.issues.settings().then(show, () => {});
      }
    };
    saving.current = saving.current.then(work);
  }

  function rename(was: string, name: string): boolean {
    if (settings === null) return false;
    const now = name.trim();
    if (now === was) return true;
    const wrong = nameProblem(settings, now, was);
    setError(wrong);
    if (wrong !== null) return false;
    save(withRenamed(settings, was, now), [[was, now]]);
    return true;
  }

  function add(name: string): boolean {
    if (settings === null) return false;
    const wrong = nameProblem(settings, name);
    setError(wrong);
    if (wrong !== null) return false;
    save({ ...settings, columns: [...settings.columns, name.trim()] });
    const id = nextId.current++;
    setIds([...ids, id]);
    setAdding(false);
    setOpen(id);
    return true;
  }

  function shift(column: string, at: number, by: -1 | 1) {
    if (settings === null) return;
    const moved = [...ids];
    [moved[at], moved[at + by]] = [moved[at + by]!, moved[at]!];
    setIds(moved);
    save(withShifted(settings, column, by));
  }

  const writes = settings !== null && hosts.every((kind) => settings[kind].agentsWrite);
  const unmapped = settings === null ? "" : placedIn(settings, scopes, null);

  return (
    <div
      className="board-settings"
      role="dialog"
      aria-label="Columns and statuses"
      tabIndex={-1}
      ref={panel}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <header>
        <h3>Columns and statuses</h3>
        <IconButton icon="close" label="Close" onClick={close} />
      </header>
      {settings === null ? (
        error === null && <p className="placeholder">Reading the columns…</p>
      ) : (
        <>
          <ul aria-label="Columns">
            {settings.columns.map((column, at) => (
              <li key={ids[at]}>
                <button
                  type="button"
                  className="board-settings-column"
                  aria-expanded={open === ids[at]}
                  onClick={() => {
                    setError(null);
                    setOpen(open === ids[at] ? null : ids[at]!);
                  }}
                >
                  <span className="name">{column}</span>
                  <span className="placed">{placedIn(settings, scopes, column)}</span>
                </button>
                {open === ids[at] && (
                  <div className="board-settings-edit">
                    <div className="named">
                      <NameField
                        label={`Name of ${column}`}
                        name={column}
                        onName={(name) => rename(column, name)}
                      />
                      <IconButton
                        icon="back"
                        label={`Move ${column} left`}
                        disabled={at === 0}
                        onClick={() => shift(column, at, -1)}
                      />
                      <IconButton
                        icon="forward"
                        label={`Move ${column} right`}
                        disabled={at === settings.columns.length - 1}
                        onClick={() => shift(column, at, 1)}
                      />
                      {settings.columns.length > 1 && (
                        <Button
                          variant="ghost"
                          onClick={() => {
                            save(withoutColumn(settings, column));
                            setIds(ids.filter((id) => id !== ids[at]));
                            setOpen(null);
                          }}
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                    <Statuses
                      settings={settings}
                      scopes={scopes}
                      column={column}
                      onPlace={(scope, status, placed) =>
                        save(withPlace(settings, scope, status, placed ? column : null))
                      }
                    />
                  </div>
                )}
              </li>
            ))}
            {unmapped !== "" && (
              <li className="board-settings-column">
                <span className="name">Unmapped</span>
                <span className="placed">{unmapped}</span>
              </li>
            )}
          </ul>
          {adding && (
            <div className="board-settings-edit">
              <NameField label="Name of the new column" name="" onName={add} />
            </div>
          )}
        </>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {settings !== null && (
        <footer>
          <Button onClick={() => setAdding(true)}>+ Column</Button>
          {hosts.length > 0 && (
            <button
              type="button"
              className="board-settings-write"
              aria-pressed={writes}
              onClick={() =>
                save(
                  hosts.reduce(
                    (now, kind) => ({ ...now, [kind]: { ...now[kind], agentsWrite: !writes } }),
                    settings,
                  ),
                )
              }
            >
              Write status back to {hosts.map((kind) => SOURCE_NAMES[kind]).join(" and ")}
              {writes && <Icon name="check" size="sm" />}
            </button>
          )}
        </footer>
      )}
    </div>
  );
}

/** Takes the name on Enter, or when you leave it; one that can't be stays to be mended. */
function NameField({
  label,
  name,
  onName,
}: {
  label: string;
  name: string;
  onName(name: string): boolean;
}) {
  const [text, setText] = useState(name);
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) onName(text);
  }
  return (
    <input
      aria-label={label}
      value={text}
      placeholder="Blocked on design"
      autoFocus
      onChange={(event) => setText(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => text.trim() !== name && text.trim() !== "" && onName(text)}
    />
  );
}

/** Every status of every source; those in the column are pressed. */
function Statuses({
  settings,
  scopes,
  column,
  onPlace,
}: {
  settings: TrackerSettings;
  scopes: StatusScope[];
  column: string;
  onPlace(scope: string, status: string, placed: boolean): void;
}) {
  return scopes.map(({ source, scope, statuses }) => (
    <div
      key={scope}
      className="statuses"
      role="group"
      aria-label={`${SOURCE_NAMES[source]} statuses`}
    >
      <span>{SOURCE_NAMES[source]}</span>
      {statuses.map((status) => {
        const here = placeOf(settings, scope, status) === column;
        return (
          <button
            key={status}
            type="button"
            className="issue-chip"
            aria-pressed={here}
            onClick={() => onPlace(scope, status, !here)}
          >
            {status}
          </button>
        );
      })}
    </div>
  ));
}
