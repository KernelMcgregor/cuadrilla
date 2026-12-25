// The Workflows view: its sidebar (Side), and beside it the library of the workflows the lookup
// finds (the folder's, the user's and the built-in ones; WorkflowsLibrary), the Roles page
// (RolesPage), or an editor for a workflow, a duplicate of one, an imported file or a new one,
// with the workflow's runs in the folder under it. The editor has
// three views: Visual (a canvas of the steps, WorkflowCanvas.tsx), a form generated from the
// workflow JSON Schema, and the raw YAML. The Visual and YAML views share the file's text: a
// canvas edit is written into it with its comments kept (yamlDoc.ts), and the text is read back
// when the canvas opens. agentd converts the form's data and checks the workflow
// (`/api/workflows/check`) as you edit, when the view changes, on Check and before a save; the
// save goes to the repo's or the user's folder.

import { useCallback, useEffect, useRef, useState } from "react";

import { problem as message } from "../chats/api";
import { Dot } from "../design/Badge";
import { Button } from "../design/Button";
import { Segmented } from "../design/Segmented";
import { useLiveState } from "../tasks/useLiveState";
import { RunHistory } from "./RunHistory";
import { TryOnIssue } from "./TryOnIssue";
import { SchemaForm, type FieldError } from "./SchemaForm";
import type { Schema } from "./schema";
import { copyName, titled, workflowTitle, type Source } from "./library";
import { RolesPage } from "./RolesPage";
import { Side, type Page } from "./Side";
import { WorkflowCanvas } from "./WorkflowCanvas";
import { WorkflowsLibrary } from "./WorkflowsLibrary";
import {
  asChecked,
  asNotes,
  asWorkflowList,
  blank,
  ORIGIN_LABEL,
  type Checked,
  type Target,
  type WorkflowList,
  type WorkflowRow,
} from "./workflows";
import { parse, patch } from "./yamlDoc";

type View = "visual" | "form" | "yaml";

const VIEWS = [
  ["visual", "Visual"],
  ["form", "Form"],
  ["yaml", "YAML"],
] as const;

/** How long the editor waits after an edit before agentd checks it. */
const CHECK_AFTER_MS = 500;

/** A workflow with steps opens on its canvas; one without, in the form. */
const firstView = (row: WorkflowRow | null): View =>
  row !== null && Array.isArray(row.data.steps) ? "visual" : "form";

interface Draft {
  /** The workflow it started from; null for a new one. */
  original: WorkflowRow | null;
  /** What a new one came from: `Copy of fast`, `Imported from fast.yaml`. */
  from?: string;
  /** What an imported file had that did not carry over. */
  notes?: string[];
  data: Record<string, unknown>;
  text: string;
  /** Whether `data` and `text` say the same: the other view's edits are not converted yet. */
  dataFresh: boolean;
  textFresh: boolean;
  /** Bumped when the draft is replaced, so the form starts over. */
  key: number;
  /** Bumped by every edit, so agentd checks it. */
  revision: number;
}

/** Why the draft can't be tried on an issue as it stands, else null: a trial runs the saved
 *  file (core/chats.py in services/agentd), and only a workflow with steps. */
function untried(draft: Draft): string | null {
  if (draft.revision > 0) return "Save your changes to try them.";
  if (!Array.isArray(draft.original?.data.steps)) {
    return "Only a workflow with steps can be tried.";
  }
  return null;
}

const call = (method: "GET" | "POST", path: string, body?: unknown) =>
  window.openfleet.agentd.call(method, path, body);

/** Which draft this is and which edit of it. */
const versionOf = (draft: Draft) => `${draft.key}:${draft.revision}`;

/** Whether `target` already holds the draft as it is. */
const isSaved = (draft: Draft, target: Target) =>
  draft.original !== null && draft.original.origin === target && draft.revision === 0;

/** `show`: the workflow to open; a new object opens it again. */
export function WorkflowsPanel({ show }: { show?: { project: string; name: string } }) {
  const { state, running, starts } = useLiveState();
  // The window's folder; "" before it is known, or without one (the user's and built-in ones).
  const project = state?.projects[0]?.name ?? "";
  const [page, setPage] = useState<Page>("workflows");
  const [source, setSource] = useState<Source>("all");
  const [list, setList] = useState<WorkflowList | null>(null);
  /** The project `list` is of. */
  const [listOf, setListOf] = useState<string | null>(null);
  const [schema, setSchema] = useState<Schema | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [view, setView] = useState<View>("form");
  const [error, setError] = useState<FieldError | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [target, setTarget] = useState<Target>("user");
  const [busy, setBusy] = useState(false);
  /** The draft Check last found no mistake in, until it is edited. */
  const [passed, setPassed] = useState<string | null>(null);
  /** What the last copy to another place left to check. */
  const [copyNotes, setCopyNotes] = useState<string[]>([]);
  const [copying, setCopying] = useState(false);
  /** The last copy: only it may show its notes, and only in the library it was made from. */
  const copies = useRef(0);
  /** The draft on screen, for a reply that comes after it changed. */
  const shown = useRef(draft);
  shown.current = draft;
  const latest = useRef(0);
  /** The pending check of an edit, and the ticket of the last one: only it may show its error. */
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const checking = useRef(0);

  const read = useCallback(async (): Promise<WorkflowList | null> => {
    // Only the last read counts: the project settles once the live state comes.
    const ticket = ++latest.current;
    try {
      const query = project ? `?${new URLSearchParams({ project })}` : "";
      const next = asWorkflowList(await call("GET", `/api/workflows${query}`));
      if (ticket !== latest.current) return null;
      if (next === null) throw new Error("agentd sent no list of workflows");
      setList(next);
      setListOf(project);
      setLoadError(null);
      return next;
    } catch (failed) {
      if (ticket === latest.current) setLoadError(message(failed));
      return null;
    }
  }, [project]);

  // Another project closes the draft, and its list is another one; a restarted service does not.
  useEffect(() => {
    setDraft(null);
    setList(null);
    forgetCopy();
  }, [project]);

  useEffect(() => {
    void read();
  }, [read, starts]);

  useEffect(() => {
    call("GET", "/api/workflows/schema")
      .then((raw) => setSchema(raw as Schema))
      .catch((failed) => setLoadError(message(failed)));
  }, [starts]);

  function open(row: WorkflowRow | null, targets: Target[], fresh?: Omit<Draft, "key" | "revision">) {
    const next: Draft = {
      ...(fresh ?? {
        original: row,
        data: row ? row.data : blank(),
        text: row ? row.text : "",
        dataFresh: true,
        textFresh: row !== null,
      }),
      key: Date.now(),
      revision: 0,
    };
    shown.current = next; // a reply may come before the next render
    setDraft(next);
    setError(null);
    setFailure(null);
    forgetCopy();
    const own = row && (targets as string[]).includes(row.origin) ? (row.origin as Target) : null;
    setTarget(own ?? targets[0] ?? "user");
  }

  /** A new workflow with the row's fields under a name no listed workflow has. */
  function duplicate(row: WorkflowRow, targets: Target[]) {
    const names = list?.workflows.map((each) => each.name) ?? [];
    const data = { ...structuredClone(row.data), name: copyName(row.name, names) };
    setView("form");
    open(null, targets, {
      original: null,
      from: `Copy of ${row.name}`,
      data,
      text: "",
      dataFresh: true,
      textFresh: false,
    });
  }

  function forgetCopy() {
    copies.current += 1;
    setCopyNotes([]);
    setCopying(false);
  }

  /** Copy a workflow and its roles to the folder's repo, or with null to the user's folder. */
  async function copyTo(row: WorkflowRow, to: string | null) {
    forgetCopy();
    setLoadError(null);
    setCopying(true);
    const ticket = copies.current;
    try {
      const body = { name: row.name, project: project || null, to };
      const notes = asNotes(await call("POST", "/api/workflows/copy", body));
      if (ticket !== copies.current) return;
      setCopyNotes(notes);
      void read();
    } catch (failed) {
      if (ticket === copies.current) setLoadError(message(failed));
    } finally {
      if (ticket === copies.current) setCopying(false);
    }
  }

  /** A new workflow from a file's text, in the YAML view so its comments stay, with agentd's
   *  check of it. agentd converts an Archon workflow, and says what did not carry over. */
  async function importFile(file: File, targets: Target[]) {
    let text: string;
    try {
      text = await file.text();
    } catch (failed) {
      setLoadError(message(failed));
      return;
    }
    const fresh = {
      original: null,
      from: `Imported from ${file.name}`,
      data: blank(),
      text,
      dataFresh: false,
      textFresh: true,
    };
    setView("yaml");
    open(null, targets, fresh);
    // Opened first, so a failure shows in the editor.
    let reply: unknown;
    try {
      reply = await call("POST", "/api/workflows/convert", { text });
    } catch (failed) {
      if (shown.current?.text === text) setFailure(message(failed));
      return;
    }
    if (shown.current?.text !== text) return; // closed, edited or another one meanwhile
    const checked = asChecked(reply);
    const notes = asNotes(reply);
    setError(checked.error);
    const { data } = checked;
    if (data === null) return;
    setDraft((now) =>
      now?.text === text ? { ...now, data, text: checked.text, notes, dataFresh: true } : now,
    );
  }

  // The workflow to show: read again, in case it is newer than the list, and opened once the
  // list of its project has it.
  const opened = useRef<typeof show>(undefined);
  useEffect(() => {
    if (show === undefined) return;
    setPage("workflows");
    void read();
    // Not on a new `read`, which comes with another project and is called by the effect above.
  }, [show]);
  useEffect(() => {
    if (show === undefined || opened.current === show || list === null) return;
    if (project !== show.project || listOf !== project) return;
    const row = list.workflows.find((each) => each.name === show.name);
    if (row === undefined) return;
    opened.current = show;
    setView(firstView(row));
    open(row, list.targets);
  }, [show, list, listOf, project]);

  /** agentd's check of the draft as the current view holds it. */
  async function check(from: View, current: Draft): Promise<Checked | null> {
    try {
      const body = from === "form" ? { data: current.data } : { text: current.text };
      const checked = asChecked(await call("POST", "/api/workflows/check", body));
      setFailure(null);
      return checked;
    } catch (failed) {
      setFailure(message(failed));
      return null;
    }
  }

  /** An edit's check waits until the edits pause; a newer check or a view change drops it. */
  useEffect(() => {
    if (draft === null || draft.revision === 0) return;
    const ticket = ++checking.current;
    const current = draft;
    const from = view;
    pending.current = setTimeout(() => {
      void check(from, current).then((checked) => {
        if (checked !== null && ticket === checking.current) setError(checked.error);
      });
    }, CHECK_AFTER_MS);
    return () => {
      if (pending.current !== null) clearTimeout(pending.current);
    };
    // Only an edit starts a check; the rest of the draft and the view come with it.
  }, [draft?.revision]);

  function dropPendingCheck() {
    checking.current += 1;
    if (pending.current !== null) clearTimeout(pending.current);
  }

  const edited = (current: Draft, change: Partial<Draft>): Draft => ({
    ...current,
    ...change,
    revision: current.revision + 1,
  });

  async function switchTo(next: View) {
    if (draft === null || next === view) return;
    dropPendingCheck();
    if (next === "visual" && view === "yaml") {
      // The canvas reads the text itself, so the file's comments stay with it.
      const read = parse(draft.text);
      if (read.data === null) {
        setError({ field: "", message: read.error ?? "not a workflow" });
        return;
      }
      setDraft({ ...draft, data: read.data, dataFresh: true, textFresh: true });
      setView(next);
      return;
    }
    const stale = next === "form" ? !draft.dataFresh : !draft.textFresh;
    if (!stale && next === "form") setDraft({ ...draft, key: draft.key + 1 });
    if (stale) {
      const checked = await check(view, draft);
      if (checked === null) return;
      setError(checked.error);
      if (checked.data === null) return; // YAML that does not parse stays in the YAML view
      setDraft({
        ...draft,
        data: checked.data,
        text: checked.text,
        dataFresh: true,
        textFresh: true,
        key: next === "form" ? draft.key + 1 : draft.key,
      });
    }
    setView(next);
  }

  async function checkNow() {
    if (draft === null) return;
    dropPendingCheck();
    const checked = await check(view, draft);
    if (checked === null) return;
    setError(checked.error);
    setPassed(checked.error === null ? versionOf(draft) : null);
  }

  async function save() {
    if (draft === null || list === null) return;
    setBusy(true);
    dropPendingCheck();
    try {
      const checked = await check(view, draft);
      if (checked === null) return;
      setError(checked.error);
      if (checked.error !== null || checked.data === null) return;
      const { original } = draft;
      const replace =
        original !== null && original.origin === target && original.name === checked.data.name;
      // The text when it is current, so an untouched form keeps the file's comments.
      const body = view !== "form" || draft.textFresh ? { text: draft.text } : { data: draft.data };
      const reply = (await call("POST", "/api/workflows/save", {
        project: project || null,
        to: target,
        replace,
        ...body,
      })) as { workflow?: WorkflowRow };
      const saved = reply.workflow;
      const fresh = await read();
      const row = fresh?.workflows.find((each) => each.name === saved?.name) ?? saved ?? null;
      if (row) open(row, fresh?.targets ?? list.targets);
    } catch (failed) {
      setFailure(message(failed));
    } finally {
      setBusy(false);
    }
  }

  const targets = list?.targets ?? ["user"];

  if (page === "roles") {
    return (
      <div className="workflows" data-page="roles" data-stale={!running}>
        <RolesPage project={project} state={state} starts={starts} page={page} onPage={setPage} />
      </div>
    );
  }

  const current = list?.running ?? [];
  return (
    <div className="workflows" data-page="workflows" data-stale={!running}>
      <Side
        page={page}
        onPage={setPage}
        rows={list?.workflows ?? []}
        source={source}
        onSource={(next) => {
          setSource(next);
          setDraft(null);
        }}
      >
        {current.length > 0 && (
          <>
            <h3 className="workflows-heading">Running now</h3>
            <ul className="workflows-running" aria-label="Running now">
              {current.map((run) => (
                <li key={run.chat} title={run.place === null ? undefined : `Step ${run.place}`}>
                  <Dot tone={run.waiting ? "waiting" : "working"} aria-hidden="true" />
                  <span className="workflows-running-title">{run.title}</span>
                  <span className="workflows-running-step">
                    {run.step === null ? workflowTitle(run.workflow) : titled(run.step)}
                    {run.waiting && <span className="ui-unseen">, waiting on you</span>}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="workflows-about">
          Workflows are YAML files in <code>.agents/workflows/</code>, so they live with the code.
        </p>
      </Side>
      {draft === null ? (
        <WorkflowsLibrary
          list={list}
          source={source}
          project={project !== ""}
          error={loadError}
          onRetry={() => void read()}
          notes={<Notes notes={copyNotes} />}
          onOpen={(row) => {
            setView(firstView(row));
            open(row, targets);
          }}
          onDuplicate={(row) => duplicate(row, targets)}
          copying={copying}
          onCopy={(row) => void copyTo(row, row.origin === "repo" ? null : project)}
          onNew={() => {
            setView("form");
            open(null, targets);
          }}
          onImport={(file) => void importFile(file, targets)}
        />
      ) : (
        <section className="editor" aria-label="Workflow editor">
          {loadError !== null && (
            <p className="error" role="alert">
              {loadError}
            </p>
          )}
          <header>
            <Button variant="ghost" onClick={() => setDraft(null)}>
              ← All workflows
            </Button>
            <h3>{draft.original ? draft.original.name : "New workflow"}</h3>
            {draft.from && <span className="origin">{draft.from}</span>}
            {draft.original && (
              <span className="origin">{ORIGIN_LABEL[draft.original.origin]}</span>
            )}
            <Segmented
              label="View"
              options={VIEWS}
              value={view}
              onChange={(next) => void switchTo(next)}
            />
          </header>
          <Notes notes={draft.notes ?? []} />
          {failure !== null && (
            <p className="error" role="alert">
              {failure}
            </p>
          )}
          {error !== null && (view !== "form" || error.field === "") && (
            <p className="error" role="alert">
              {error.field ? `${error.field}: ${error.message}` : error.message}
            </p>
          )}
          {view === "visual" ? (
            schema === null ? (
              <p className="placeholder">Reading the schema…</p>
            ) : (
              <WorkflowCanvas
                schema={schema}
                data={draft.data}
                error={error}
                onChange={(data) =>
                  setDraft(
                    edited(draft, {
                      data,
                      text: patch(draft.text, data),
                      dataFresh: true,
                      textFresh: true,
                    }),
                  )
                }
              />
            )
          ) : view === "form" ? (
            schema === null ? (
              <p className="placeholder">Reading the schema…</p>
            ) : (
              <SchemaForm
                key={draft.key}
                schema={schema}
                value={draft.data}
                error={error}
                onChange={(data) =>
                  setDraft(
                    // Written into the file's own text, when there is one, so its comments stay.
                    edited(
                      draft,
                      draft.textFresh ? { data, text: patch(draft.text, data) } : { data },
                    ),
                  )
                }
              />
            )
          ) : (
            <textarea
              className="yaml"
              aria-label="YAML"
              spellCheck={false}
              value={draft.text}
              onChange={(event) =>
                setDraft(edited(draft, { text: event.target.value, dataFresh: false }))
              }
            />
          )}
          <footer>
            <label>
              Save to
              <select
                value={target}
                onChange={(event) => setTarget(event.target.value as Target)}
              >
                {targets.map((name) => (
                  <option key={name} value={name}>
                    {ORIGIN_LABEL[name]}
                  </option>
                ))}
              </select>
            </label>
            <Button disabled={passed === versionOf(draft)} onClick={() => void checkNow()}>
              {passed === versionOf(draft) ? "Checked" : "Check"}
            </Button>
            <Button variant="primary" disabled={busy || isSaved(draft, target)} onClick={() => void save()}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </footer>
          {draft.original && project !== "" && (
            <>
              <TryOnIssue
                project={project}
                workflow={draft.original.name}
                unsaved={untried(draft)}
              />
              <RunHistory project={project} workflow={draft.original.name} state={state} />
            </>
          )}
        </section>
      )}
    </div>
  );
}

/** What did not carry over from a file or to another place. */
function Notes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null;
  return (
    <details className="workflow-notes" open>
      <summary>Check these ({notes.length})</summary>
      <ul>
        {notes.map((note, n) => (
          <li key={n}>{note}</li>
        ))}
      </ul>
    </details>
  );
}
