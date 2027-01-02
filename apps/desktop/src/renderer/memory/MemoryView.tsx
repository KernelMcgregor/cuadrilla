// The Memory view (ADR 0015, ADR 0017): the window's project's memory only, the user memory with
// it. The sidebar holds the search, the kinds with their counts and the memory cards waiting for
// your OK; the list the entries of the kind picked, and beside it the entry picked, the first one
// until you pick: where it came from, why it was saved, whom it applies to (which moves it), who gets
// it, Edit, Still valid and Forget. Add note writes one of your own (AddNote.tsx). A card is kept
// or dropped in place, as in the Inbox. Every write reads the listing again. As docs/design/19
// draws it.

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { problem } from "../chats/api";
import { answerPath } from "../inbox/inbox";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Empty } from "../design/Empty";
import { Field } from "../design/Field";
import { wordOf } from "../design/glossary";
import { Icon } from "../design/Icon";
import { List, ListRow, Rows } from "../design/List";
import { Markdown } from "../design/Markdown";
import { useTerm } from "../design/Term";
import { memoryEntry, type DecisionView } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { AddNote } from "./AddNote";
import {
  APPLIES,
  appliesTo,
  asEntries,
  cameFrom,
  countKinds,
  dayOf,
  entriesOf,
  inOrder,
  KINDS,
  kindName,
  kindOf,
  kindTitle,
  lineOf,
  memoryPath,
  reasons,
  typeMeaning,
  TYPES,
  typeName,
  usedBy,
  waitingCards,
  waitingWords,
  whereKept,
  type Kind,
  type MemoryEntry,
} from "./memory";

const FLAGS: Record<string, [string, string]> = {
  stale: ["Stale", "Not validated for more than 90 days"],
  conflict: ["Conflict", "Another entry has the same title but a different body"],
};

/** What the sidebar picked: a kind of entries, or the cards waiting for your OK. */
type Picked = Kind | "waiting";

const PRIVATE = ["private", "Only me, in this project"] as const;

const keyOf = (entry: MemoryEntry) => `${entry.scope}:${entry.id}`;

/** `show`: the entry to show, by its title; a new object shows it again. */
export function MemoryView({ show }: { show?: { project: string; title: string } }) {
  const { state, running, starts } = useLiveState();
  const project = state?.projects[0]?.name ?? null;
  const [entries, setEntries] = useState<MemoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked>("all");
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [shown, setShown] = useState(show);
  const [wanted, setWanted] = useState(show?.title ?? null);
  const [adding, setAdding] = useState(false);
  if (show !== shown) {
    setShown(show);
    setWanted(show?.title ?? null);
    setPicked("all");
    setQ("");
    setAdding(false);
  }
  const latest = useRef(0);
  const cards = project === null ? [] : waitingCards(state, project);

  const read = useCallback(async () => {
    if (project === null) return;
    // Only the last read counts: an earlier one may answer after it.
    const ticket = ++latest.current;
    try {
      const next = asEntries(await window.openfleet.agentd.call("GET", memoryPath(project)));
      if (ticket !== latest.current) return;
      setEntries(next ?? []);
      setError(null);
    } catch (failure) {
      if (ticket === latest.current) setError(problem(failure));
    }
  }, [project]);

  // A card kept adds an entry: read again when the cards change.
  const waiting = cards.map((card) => card.id).join(",");
  useEffect(() => {
    void read();
  }, [read, starts, waiting]);

  // The entry the palette opened, once the listing has it.
  const found =
    wanted === null ? undefined : entries?.find((entry) => entry.title === wanted);
  useEffect(() => {
    if (found === undefined) return;
    setChosen(keyOf(found));
    setWanted(null);
  }, [found]);

  if (state === null || project === null) {
    return (
      <div className="memory-view">
        <aside className="memory-side" aria-label="Memory kinds">
          <h2 id="view-memory">Memory</h2>
        </aside>
        <section className="memory-list">
          {state !== null && <Empty icon="memory">What agents learn in a folder shows here.</Empty>}
        </section>
      </div>
    );
  }

  const listed = entries ?? [];
  const counts = countKinds(listed);
  // Its last card answered, the list of cards gives way to the entries.
  const at = picked === "waiting" && cards.length === 0 ? "all" : picked;
  const rows = at === "waiting" ? [] : inOrder(entriesOf(listed, at, q));
  // The entry picked, while the kind and search keep it in the list; else the first.
  const entry = rows.find((each) => keyOf(each) === chosen) ?? rows[0] ?? null;

  return (
    <div className="memory-view" data-stale={!running}>
      <aside className="memory-side" aria-label="Memory kinds">
        <h2 id="view-memory">Memory</h2>
        <p className="memory-scope">
          <Icon name="folder" size="sm" /> {project} only
        </p>
        <label className="memory-search">
          <Icon name="search" size="sm" />
          <input
            type="search"
            aria-label="Search memory"
            placeholder="Search memory"
            value={q}
            onChange={(event) => {
              setQ(event.target.value);
              if (at === "waiting") setPicked("all");
            }}
          />
        </label>
        <div className="memory-kinds" data-empty={listed.length === 0 || undefined}>
          <List label="Kinds">
            {KINDS.filter(([kind]) => kind !== "fact" || counts.fact > 0).map(([kind, title]) => (
              <KindRow
                key={kind}
                kind={kind}
                title={title}
                count={counts[kind]}
                selected={at === kind}
                onPick={() => setPicked(kind)}
              />
            ))}
          </List>
        </div>
        {cards.length > 0 && (
          <>
            <h3 className="memory-heading">Waiting for your OK</h3>
            <button
              type="button"
              className="memory-waiting"
              aria-current={at === "waiting" ? "true" : undefined}
              onClick={() => setPicked("waiting")}
            >
              {waitingWords(cards)}
            </button>
          </>
        )}
        {listed.length > 0 && (
          <p className="memory-about">
            This project's memory is in .agents/ and .knowledge/. When you correct an agent the same
            way twice, it's suggested here.
          </p>
        )}
      </aside>
      <section className="memory-list" aria-labelledby="memory-list-title">
        <header className="memory-head">
          <h3 id="memory-list-title">
            {at === "waiting" ? "Waiting for your OK" : at === "all" ? "Memory" : kindTitle(at)}
          </h3>
          {listed.length > 0 && (
            <p title={`What agents learned in ${project}, mostly from you`}>
              What agents learned in {project}, mostly from you
            </p>
          )}
          <Button onClick={() => setAdding(true)}>
            <Icon name="add" size="sm" />
            Add note
          </Button>
        </header>
        {!running && <p className="stale">The service is not running; this may be out of date.</p>}
        {error !== null && entries !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {at === "waiting" ? (
          <Rows className="memory-cards" aria-label="Suggestions">
            {cards.map((card) => (
              <li key={card.id}>
                <WaitingCard card={card} />
              </li>
            ))}
          </Rows>
        ) : entries === null && error !== null ? (
          <Empty
            icon="memory"
            failed
            action={
              <Button variant="primary" onClick={() => void read()}>
                Try again
              </Button>
            }
          >
            {error}
          </Empty>
        ) : entries === null ? (
          <p className="placeholder">Reading memory…</p>
        ) : listed.length === 0 ? (
          <Empty
            icon="memory"
            action={
              <Button variant="primary" onClick={() => setAdding(true)}>
                Add a note
              </Button>
            }
          >
            What agents learn in {project} shows here, starting with your corrections.
          </Empty>
        ) : rows.length === 0 ? (
          <Empty
            icon="memory"
            action={
              <Button
                variant="primary"
                onClick={() => {
                  setPicked("all");
                  setQ("");
                }}
              >
                Show everything
              </Button>
            }
          >
            No memory matches.
          </Empty>
        ) : (
          <Rows className="memory-entries" aria-label="Memory entries">
            {rows.map((each) => (
              <EntryCard
                key={keyOf(each)}
                entry={each}
                selected={!adding && each === entry}
                onPick={() => {
                  setAdding(false);
                  setChosen(keyOf(each));
                }}
              />
            ))}
          </Rows>
        )}
      </section>
      {adding ? (
        <AddNote
          project={project}
          onClose={() => setAdding(false)}
          onAdded={async (added) => {
            await read();
            // Wherever it was written, it shows.
            setPicked("all");
            setQ("");
            setChosen(keyOf(added));
            setAdding(false);
          }}
        />
      ) : (
        entry !== null && (
          <EntryDetail
            key={keyOf(entry)}
            entry={entry}
            project={project}
            onChanged={async (now) => {
              await read();
              if (now !== undefined) setChosen(keyOf(now));
            }}
          />
        )
      )}
    </div>
  );
}

/** A kind in the sidebar, with what it holds in a tooltip. */
function KindRow({
  kind,
  title,
  count,
  selected,
  onPick,
}: {
  kind: Kind;
  title: string;
  count: number;
  selected: boolean;
  onPick(): void;
}) {
  const term = useTerm(kind === "all" ? null : wordOf(kindName(kind)), { beside: true });
  return (
    <>
      <ListRow {...term.props} title={title} meta={count} selected={selected} onClick={onPick} />
      {term.tip}
    </>
  );
}

function EntryCard({
  entry,
  selected,
  onPick,
}: {
  entry: MemoryEntry;
  selected: boolean;
  onPick(): void;
}) {
  return (
    <li>
      <button
        type="button"
        className="memory-entry"
        aria-current={selected ? "true" : undefined}
        onClick={onPick}
      >
        <span className="memory-title">
          <strong>{entry.title}</strong>
          <KindBadge entry={entry} />
          {entry.scope === "user" && <Badge>All my projects</Badge>}
          {entry.flags.map((flag) => (
            <Badge key={flag} tone={flag === "conflict" ? "failed" : "waiting"}>
              {FLAGS[flag]?.[0] ?? flag}
            </Badge>
          ))}
        </span>
        <span className="memory-line">
          <Markdown text={lineOf(entry)} inline links={false} />
        </span>
        <span className="memory-from">{cameFrom(entry)}</span>
      </button>
    </li>
  );
}

/** `stop`: Tab stops at it; not on a card, where it repeats down the list inside a button. */
function KindBadge({ entry, stop = false }: { entry: MemoryEntry; stop?: boolean }) {
  const kind = kindOf(entry);
  const { props, tip } = useTerm(kind === null ? null : wordOf(kindName(kind)));
  return (
    kind !== null && (
      <>
        <dfn {...props} className="term memory-kind" data-kind={kind} tabIndex={stop ? 0 : undefined}>
          {kindName(kind)}
        </dfn>
        {tip}
      </>
    )
  );
}

/** Your words, each with the chat and the day it was said; with no chat known, whose they are. */
function Reasons({ entry }: { entry: MemoryEntry }) {
  const evidence = entry.evidence ?? [];
  const said =
    evidence.length > 0
      ? [...evidence]
          .reverse()
          .map(({ words, ts, chat }) => ({
            words,
            by: `${chat === null ? "You" : `You, in ${chat}`} · ${dayOf(ts)}`,
          }))
      : reasons(entry).map((words) => ({
          words,
          by: kindOf(entry) === "learned" ? "You" : cameFrom(entry),
        }));
  return (
    <ul className="memory-reasons">
      {said.map(({ words, by }, at) => (
        <li key={at}>
          <q>{words}</q>
          <span>{by}</span>
        </li>
      ))}
    </ul>
  );
}

/** A memory card: what it would remember and why; an answer keeps it for this project or all of
 *  them, or drops it. */
function WaitingCard({ card }: { card: DecisionView }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const entry = memoryEntry(card) ?? {};

  async function answer(option: string) {
    setBusy(true);
    setError(null);
    try {
      await window.openfleet.agentd.call("POST", answerPath(card.id), { answer: option });
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="memory-card" aria-label={entry.title ?? card.question}>
      <h4>{entry.title ?? "Remember this?"}</h4>
      {entry.body && <Markdown text={entry.body} />}
      <p className="memory-note">
        <Markdown text={card.question ?? ""} inline />
      </p>
      <div className="memory-actions" role="group" aria-label="Remember where">
        {(card.options ?? []).map((option) => (
          <Button
            key={option}
            variant={option === card.recommendation ? "primary" : undefined}
            disabled={busy}
            onClick={() => void answer(option)}
          >
            {option}
          </Button>
        ))}
      </div>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

function EntryDetail({
  entry,
  project,
  onChanged,
}: {
  entry: MemoryEntry;
  project: string;
  /** Read it again; `now`: the entry as it is, where a write moved it. */
  onChanged(now?: MemoryEntry): Promise<void>;
}) {
  const [mode, setMode] = useState<"show" | "edit" | "forget">("show");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The user memory is named without a project.
  const named = { project: entry.scope === "user" ? null : project, scope: entry.scope, id: entry.id };

  async function write(
    action: "edit" | "validate" | "move" | "delete",
    extra = {},
  ): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const reply = (await window.openfleet.agentd.call("POST", `/api/memory/${action}`, {
        ...named,
        ...extra,
      })) as { entry?: MemoryEntry };
      await onChanged(action === "move" ? reply.entry : undefined);
      return true;
    } catch (failure) {
      setError(problem(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="memory-detail" aria-label={entry.title}>
      <header>
        <KindBadge entry={entry} stop />
        <span className="memory-file">{whereKept(entry)}</span>
      </header>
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
          <h3>{entry.title}</h3>
          {entry.flags.map((flag) => {
            const [label, title] = FLAGS[flag] ?? [flag, flag];
            return (
              <p key={flag} className="memory-flag" data-flag={flag}>
                <Badge tone={flag === "conflict" ? "failed" : "waiting"}>{label}</Badge> {title}
              </p>
            );
          })}
          {!entry.active && <p className="memory-note">{inactive(entry)}</p>}
          <div className="memory-body">
            <Markdown text={entry.body} />
          </div>
          <h4>Why it was saved</h4>
          <Reasons entry={entry} />
          <h4>Applies to</h4>
          <div className="memory-applies" role="group" aria-label="Applies to">
            {/* What is private stays so: it is not moved with a click. */}
            {(appliesTo(entry) === "private" ? [PRIVATE] : APPLIES).map(([to, name]) => (
              <button
                key={to}
                type="button"
                aria-pressed={appliesTo(entry) === to}
                disabled={busy || !entry.active}
                onClick={() => appliesTo(entry) !== to && void write("move", { to })}
              >
                {name}
              </button>
            ))}
          </div>
          <h4>Used by</h4>
          <p className="memory-used">{usedBy(entry)}</p>
          {entry.expires && <p className="memory-note">Until {entry.expires}</p>}
          {mode === "forget" ? (
            <div className="memory-actions memory-end" role="group" aria-label="Confirm forgetting">
              <span>Forget this? Agents stop getting it, and it can't be undone.</span>
              <Button variant="primary" disabled={busy} onClick={() => void write("delete")}>
                Forget for good
              </Button>
              <Button onClick={() => setMode("show")}>Keep</Button>
            </div>
          ) : (
            <div className="memory-actions memory-end">
              <Button onClick={() => setMode("edit")}>Edit</Button>
              {entry.active && entry.flags.includes("stale") && (
                <Button disabled={busy} onClick={() => void write("validate")}>
                  Still valid
                </Button>
              )}
              <Button onClick={() => setMode("forget")}>Forget</Button>
            </div>
          )}
        </>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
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

function EditForm({
  entry,
  busy,
  onCancel,
  onSave,
}: {
  entry: MemoryEntry;
  busy: boolean;
  onCancel(): void;
  onSave(changes: Changes): Promise<void>;
}) {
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
      <Field label="Title">
        <input {...field("title")} required />
      </Field>
      <Field label="Type" about={typeMeaning(changes.type)}>
        <select {...field("type")}>
          {/* An older type stays, until you pick another. */}
          {!TYPES.some(([type]) => type === entry.type) && (
            <option value={entry.type}>{typeName(entry.type)}</option>
          )}
          {TYPES.map(([type, name]) => (
            <option key={type} value={type}>
              {name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Body">
        <textarea {...field("body")} rows={4} required />
      </Field>
      <Field label="Paths">
        <input {...field("paths")} placeholder="apps/web/**" />
      </Field>
      <Field label="Expires">
        <input {...field("expires")} placeholder="YYYY-MM-DD" pattern="\d{4}-\d{2}-\d{2}" />
      </Field>
      <div className="memory-actions">
        <Button variant="primary" type="submit" disabled={busy}>
          Save
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
