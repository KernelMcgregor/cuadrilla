// The Workflows panel: the library of the workflows the lookup finds (a project's, the user's and
// the built-in ones; WorkflowsLibrary), and an editor with a form generated from the workflow JSON
// Schema and a raw YAML view, for a workflow, a duplicate of one, an imported file or a new one; under a workflow's
// editor, its runs in the project.
// agentd converts between the two and checks the workflow (`/api/workflows/check`) when the
// view changes, on Check and before a save; the save goes to the repo's or the user's folder.

import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "../design/Button";
import { Segmented } from "../design/Segmented";
import { useLiveState } from "../tasks/useLiveState";
import { RunHistory } from "./RunHistory";
import { SchemaForm, type FieldError } from "./SchemaForm";
import type { Schema } from "./schema";
import { copyName } from "./library";
import { WorkflowsLibrary } from "./WorkflowsLibrary";
import {
  asChecked,
  asWorkflowList,
  blank,
  ORIGIN_LABEL,
  type Checked,
  type Target,
  type WorkflowList,
  type WorkflowRow,
} from "./workflows";

type View = "form" | "yaml";

const VIEWS = [
  ["form", "Form"],
  ["yaml", "YAML"],
] as const;

interface Draft {
  /** The workflow it started from; null for a new one. */
  original: WorkflowRow | null;
  /** What a new one came from: `Copy of fast`, `Imported from fast.yaml`. */
  from?: string;
  data: Record<string, unknown>;
  text: string;
  /** Whether `data` and `text` say the same: the other view's edits are not converted yet. */
  dataFresh: boolean;
  textFresh: boolean;
  /** Bumped when the draft is replaced, so the form starts over. */
  key: number;
}

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

const call = (method: "GET" | "POST", path: string, body?: unknown) =>
  window.openfleet.agentd.call(method, path, body);

/** `show`: the workflow to open; a new object opens it again. */
export function WorkflowsPanel({ show }: { show?: { project: string; name: string } }) {
  const { state, running, starts } = useLiveState();
  const projects = state?.projects.map((project) => project.name) ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  // The first project until one is picked; "" is no project (the user's and built-in ones).
  const project = picked !== null && (picked === "" || projects.includes(picked)) ? picked : (projects[0] ?? "");
  const [list, setList] = useState<WorkflowList | null>(null);
  /** The project `list` is of. */
  const [listOf, setListOf] = useState<string | null>(null);
  const [schema, setSchema] = useState<Schema | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [view, setView] = useState<View>("form");
  const [error, setError] = useState<FieldError | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [target, setTarget] = useState<Target>("user");
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);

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

  // Another project closes the draft; a restarted service does not.
  useEffect(() => setDraft(null), [project]);

  useEffect(() => {
    void read();
  }, [read, starts]);

  useEffect(() => {
    call("GET", "/api/workflows/schema")
      .then((raw) => setSchema(raw as Schema))
      .catch((failed) => setLoadError(message(failed)));
  }, [starts]);

  function open(row: WorkflowRow | null, targets: Target[], fresh?: Omit<Draft, "key">) {
    setDraft({
      ...(fresh ?? {
        original: row,
        data: row ? row.data : blank(),
        text: row ? row.text : "",
        dataFresh: true,
        textFresh: row !== null,
      }),
      key: Date.now(),
    });
    setError(null);
    setFailure(null);
    setNotice(null);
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

  /** A new workflow from a file's text, in the YAML view so its comments stay, with agentd's
   *  check of it. */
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
    // Opened first, so a failure of the check shows in the editor.
    const checked = await check("yaml", { ...fresh, key: 0 });
    if (checked === null) return;
    setError(checked.error);
    const { data } = checked;
    if (data === null) return;
    setDraft((now) => (now?.text === text ? { ...now, data, dataFresh: true } : now));
  }

  // The workflow to show: read again, in case it is newer than the list, and opened once the
  // list of its project has it.
  const opened = useRef<typeof show>(undefined);
  useEffect(() => {
    if (show === undefined) return;
    setPicked(show.project);
    void read();
    // Not on a new `read`, which comes with another project and is called by the effect above.
  }, [show]);
  useEffect(() => {
    if (show === undefined || opened.current === show || list === null) return;
    if (project !== show.project || listOf !== project) return;
    const row = list.workflows.find((each) => each.name === show.name);
    if (row === undefined) return;
    opened.current = show;
    setView("form");
    open(row, list.targets);
  }, [show, list, listOf, project]);

  /** agentd's check of the draft as the current view holds it. */
  async function check(from: View, current: Draft): Promise<Checked | null> {
    try {
      const body = from === "yaml" ? { text: current.text } : { data: current.data };
      const checked = asChecked(await call("POST", "/api/workflows/check", body));
      setFailure(null);
      return checked;
    } catch (failed) {
      setFailure(message(failed));
      return null;
    }
  }

  async function switchTo(next: View) {
    if (draft === null || next === view) return;
    setNotice(null);
    const stale = next === "yaml" ? !draft.textFresh : !draft.dataFresh;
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
    const checked = await check(view, draft);
    if (checked === null) return;
    setError(checked.error);
    setNotice(checked.error === null ? "No problems found." : null);
  }

  async function save() {
    if (draft === null || list === null) return;
    setBusy(true);
    setNotice(null);
    try {
      const checked = await check(view, draft);
      if (checked === null) return;
      setError(checked.error);
      if (checked.error !== null || checked.data === null) return;
      const { original } = draft;
      const replace =
        original !== null && original.origin === target && original.name === checked.data.name;
      // The text when it is current, so an untouched form keeps the file's comments.
      const body =
        view === "yaml" || draft.textFresh ? { text: draft.text } : { data: draft.data };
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
      setNotice(`Saved to ${saved?.file ?? "the file"}.`);
    } catch (failed) {
      setFailure(message(failed));
    } finally {
      setBusy(false);
    }
  }

  const targets = list?.targets ?? ["user"];

  return (
    <div className="workflows" data-stale={!running}>
      {!running && <p className="stale">The service is not running; this may be out of date.</p>}
      <div className="workflows-filters">
        <label>
          Project
          <select value={project} onChange={(event) => setPicked(event.target.value)}>
            <option value="">No project (yours and built-in)</option>
            {projects.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {loadError !== null && (
        <p className="error" role="alert">
          {loadError}
        </p>
      )}
      {draft === null ? (
        list === null ? (
          loadError === null && <p className="placeholder">Reading the workflows…</p>
        ) : (
          <WorkflowsLibrary
            list={list}
            project={project !== ""}
            onOpen={(row) => {
              setView("form");
              open(row, targets);
            }}
            onDuplicate={(row) => duplicate(row, targets)}
            onNew={() => {
              setView("form");
              open(null, targets);
            }}
            onImport={(file) => void importFile(file, targets)}
          />
        )
      ) : (
        <section className="editor" aria-label="Workflow editor">
          <header>
            <Button variant="ghost" onClick={() => setDraft(null)}>
              ← All workflows
            </Button>
            <h3>{draft.original ? draft.original.name : "New workflow"}</h3>
            {draft.from && <span className="origin">{draft.from}</span>}
            {draft.original && (
              <span className="origin">
                {ORIGIN_LABEL[draft.original.origin]}
                {draft.original.origin === "built-in" &&
                  ": saving writes a copy, which then comes first"}
              </span>
            )}
            <Segmented
              label="View"
              options={VIEWS}
              value={view}
              onChange={(next) => void switchTo(next)}
            />
          </header>
          {failure !== null && (
            <p className="error" role="alert">
              {failure}
            </p>
          )}
          {error !== null && (view === "yaml" || error.field === "") && (
            <p className="error" role="alert">
              {error.field ? `${error.field}: ${error.message}` : error.message}
            </p>
          )}
          {view === "form" ? (
            schema === null ? (
              <p className="placeholder">Reading the schema…</p>
            ) : (
              <>
                <p className="hint">
                  A save after edits in the form writes the file anew, without its comments;
                  edit in the YAML view to keep them.
                </p>
                <SchemaForm
                  key={draft.key}
                  schema={schema}
                  value={draft.data}
                  error={error}
                  onChange={(data) => setDraft({ ...draft, data, textFresh: false })}
                />
              </>
            )
          ) : (
            <textarea
              className="yaml"
              aria-label="YAML"
              spellCheck={false}
              value={draft.text}
              onChange={(event) =>
                setDraft({ ...draft, text: event.target.value, dataFresh: false })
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
            <button type="button" onClick={() => void checkNow()}>
              Check
            </button>
            <Button variant="primary" disabled={busy} onClick={() => void save()}>
              Save
            </Button>
            {notice !== null && <span className="notice">{notice}</span>}
          </footer>
          {draft.original && project !== "" && (
            <RunHistory project={project} workflow={draft.original.name} state={state} />
          )}
        </section>
      )}
    </div>
  );
}
