// The Workflows view: its sidebar (Side), and beside it the library of the workflows the lookup
// finds (the folder's, the user's and the built-in ones; WorkflowsLibrary), the Roles page
// (RolesPage), Skills and tools (skills/SkillsPage.tsx), or an editor for a workflow, a duplicate of one, an imported file or a new one. The
// editor shows the steps on a canvas with an inspector (WorkflowCanvas), or the raw YAML. Both share
// the file's text: a canvas edit is written into it with its comments kept (yamlDoc.ts), and the
// text is read back when the canvas opens. agentd checks the workflow (`/api/workflows/check`) as
// you edit and before a save; the save goes to the repo's or the user's folder.

import { useCallback, useEffect, useRef, useState } from "react";

import { problem as message } from "../chats/api";
import { Dot } from "../design/Badge";
import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import { List, ListRow, Rows } from "../design/List";
import { Segmented } from "../design/Segmented";
import { SkillsPage } from "../skills/SkillsPage";
import { useLiveState } from "../tasks/useLiveState";
import { RunHistory } from "./RunHistory";
import { TryOnIssue } from "./TryOnIssue";
import type { FieldError } from "./SchemaForm";
import type { Schema } from "./schema";
import { copyName, listed, titled, workflowTitle, type Source } from "./library";
import { asRoleList, type RoleRow } from "./roles";
import { RolesPage } from "./RolesPage";
import { Side, type Page } from "./Side";
import { WorkflowCanvas } from "./WorkflowCanvas";
import { WorkflowSettings } from "./WorkflowSettings";
import { WorkflowsLibrary } from "./WorkflowsLibrary";
import {
  asChecked,
  asNotes,
  asWorkflowList,
  blank,
  type Checked,
  type Target,
  type WorkflowList,
  type WorkflowRow,
} from "./workflows";
import { parse, patch } from "./yamlDoc";

type View = "visual" | "yaml";

const VIEWS = [
  ["visual", "Visual"],
  ["yaml", "YAML"],
] as const;

/** How long the editor waits after an edit before agentd checks it. */
const CHECK_AFTER_MS = 500;

interface Draft {
  /** The workflow it started from; null for a new one. */
  original: WorkflowRow | null;
  /** What a new one came from: `Copy of fast`, `Imported from fast.yaml`. */
  from?: string;
  /** What an imported file had that did not carry over. */
  notes?: string[];
  /** The text's fields; the last ones that could be read, while the YAML does not parse. */
  data: Record<string, unknown>;
  text: string;
  /** Which draft it is. */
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

/** Under which name an edited draft is kept while another one shows. */
const NEW = "+new";
const keptAs = (draft: Draft) => draft.original?.name ?? draft.from ?? NEW;

/** Where the workflow's file is, from the repo's root or with ~; null for one with none. */
function placeOf(row: WorkflowRow | null): string | null {
  if (row === null || row.origin === "built-in") return null;
  const at = row.file.lastIndexOf(".agents/workflows/");
  if (at < 0) return row.file;
  return `${row.origin === "user" ? "~/" : ""}${row.file.slice(at)}`;
}

/** `show`: the workflow to open, `go`: the page to show; a new object does it again. */
export function WorkflowsPanel({
  show,
  go,
}: {
  show?: { project: string; name: string };
  go?: { page: Page };
}) {
  const { state, running, starts } = useLiveState();
  // The window's folder; "" before it is known, or without one (the user's and built-in ones).
  const project = state?.projects[0]?.name ?? "";
  const [page, setPage] = useState<Page>("workflows");
  const [source, setSource] = useState<Source>("all");
  const [list, setList] = useState<WorkflowList | null>(null);
  /** The project `list` is of. */
  const [listOf, setListOf] = useState<string | null>(null);
  const [schema, setSchema] = useState<Schema | null>(null);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [roles, setRoles] = useState<readonly RoleRow[]>([]);
  /** The role the inspector sent you to. */
  const [role, setRole] = useState<{ name: string } | undefined>();
  const [trying, setTrying] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [view, setView] = useState<View>("visual");
  const [error, setError] = useState<FieldError | null>(null);
  /** Why a chat cannot start on the draft as last checked; saving it is still fine. */
  const [refused, setRefused] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [target, setTarget] = useState<Target>("user");
  const [busy, setBusy] = useState(false);
  /** What the last copy to another place left to check. */
  const [copyNotes, setCopyNotes] = useState<string[]>([]);
  const [copying, setCopying] = useState(false);
  /** The last copy: only it may show its notes, and only in the library it was made from. */
  const copies = useRef(0);
  /** The draft on screen, for a reply that comes after it changed. */
  const shown = useRef(draft);
  shown.current = draft;
  const latest = useRef(0);
  /** What was edited and not saved, by name, while another workflow or the library shows. */
  const kept = useRef(new Map<string, Draft>());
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
      if (next === null) throw new Error("The service sent no list of workflows");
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
    kept.current.clear();
    setDraft(null);
    setList(null);
    forgetCopy();
  }, [project]);

  useEffect(() => {
    void read();
  }, [read, starts]);

  const readSchema = useCallback(() => {
    call("GET", "/api/workflows/schema")
      .then((raw) => {
        setSchema(raw as Schema);
        setSchemaError(null);
      })
      .catch((failed) => setSchemaError(message(failed)));
  }, []);
  useEffect(readSchema, [readSchema, starts]);

  // For what the steps run with and the roles an agent may start; without them, the names do.
  useEffect(() => {
    if (page === "roles") return; // read again when you come back from it
    let current = true;
    const query = project ? `?${new URLSearchParams({ project })}` : "";
    call("GET", `/api/roles${query}`).then(
      (raw) => current && setRoles(asRoleList(raw)?.roles ?? []),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [project, starts, page]);

  /** Closes the draft; what was edited is there when it is opened again. */
  function leave() {
    dropPendingCheck(); // its answer is about the draft that goes
    const now = shown.current;
    if (now !== null && now.revision > 0) kept.current.set(keptAs(now), now);
    shown.current = null;
    setDraft(null);
    setTrying(false);
  }

  function open(
    row: WorkflowRow | null,
    targets: Target[],
    fresh?: Pick<Draft, "from" | "data" | "text">,
  ) {
    leave();
    const data = row ? row.data : blank();
    const next: Draft = {
      ...(fresh ?? { data, text: row ? row.text : patch("", data) }),
      original: fresh ? null : row,
      key: Date.now(),
      revision: 0,
    };
    const old = fresh ? undefined : kept.current.get(keptAs(next));
    // An edit of a file that has changed since would undo that change.
    const back = old !== undefined && old.original?.text === row?.text ? old : null;
    // A copy or an import leaves the new one you were writing where it is.
    if (!fresh) kept.current.delete(keptAs(next));
    const now = back ?? next;
    shown.current = now; // a reply may come before the next render
    setDraft(now);
    setView(back !== null && parse(back.text).data === null ? "yaml" : "visual");
    setError(null);
    setRefused(null);
    setFailure(null);
    forgetCopy();
    const own = row && (targets as string[]).includes(row.origin) ? (row.origin as Target) : null;
    setTarget(own ?? targets[0] ?? "user");
  }

  /** A new workflow with the row's file under a name no listed workflow has. */
  function duplicate(row: WorkflowRow, targets: Target[]) {
    const names = list?.workflows.map((each) => each.name) ?? [];
    const data = { ...structuredClone(row.data), name: copyName(row.name, names) };
    open(null, targets, {
      from: `Copy of ${workflowTitle(row.name)}`,
      data,
      text: patch(row.text, data),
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
    open(null, targets, {
      from: `Imported from ${file.name}`,
      data: parse(text).data ?? blank(),
      text,
    });
    setView("yaml");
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
    setError(checked.error); // a refusal is among the notes
    const { data } = checked;
    if (data === null) return;
    setDraft((now) =>
      now?.text === text ? { ...now, data, text: checked.text, notes } : now,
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
    open(row, list.targets);
  }, [show, list, listOf, project]);

  useEffect(() => {
    if (go !== undefined) setPage(go.page);
  }, [go]);

  /** agentd's check of the draft. */
  async function check(current: Draft): Promise<Checked | null> {
    const shows = () => shown.current?.key === current.key;
    try {
      const checked = asChecked(await call("POST", "/api/workflows/check", { text: current.text }));
      if (shows()) setFailure(null);
      return checked;
    } catch (failed) {
      if (shows()) setFailure(message(failed));
      return null;
    }
  }

  /** An edit's check waits until the edits pause; a newer check or a view change drops it. */
  useEffect(() => {
    if (draft === null || draft.revision === 0) return;
    const ticket = ++checking.current;
    const current = draft;
    pending.current = setTimeout(() => {
      void check(current).then((checked) => {
        if (checked === null || ticket !== checking.current) return;
        setError(checked.error);
        setRefused(checked.refused);
      });
    }, CHECK_AFTER_MS);
    return () => {
      if (pending.current !== null) clearTimeout(pending.current);
    };
    // Only an edit starts a check, and a draft opened with some.
  }, [draft?.key, draft?.revision]);

  function dropPendingCheck() {
    checking.current += 1;
    if (pending.current !== null) clearTimeout(pending.current);
  }

  const edited = (current: Draft, change: Partial<Draft>): Draft => ({
    ...current,
    ...change,
    revision: current.revision + 1,
  });

  function switchTo(next: View) {
    if (draft === null || next === view) return;
    if (next === "visual") {
      // The canvas reads the text itself, so the file's comments stay with it.
      const read = parse(draft.text);
      if (read.data === null) {
        setError({ field: "", message: read.error ?? "not a workflow" });
        return;
      }
      setDraft({ ...draft, data: read.data });
    }
    setView(next);
  }

  async function save() {
    if (draft === null || list === null) return;
    setBusy(true);
    dropPendingCheck();
    try {
      const checked = await check(draft);
      if (checked === null) return;
      setError(checked.error);
      setRefused(checked.refused);
      if (checked.error !== null || checked.data === null) return;
      const { original } = draft;
      const replace =
        original !== null && original.origin === target && original.name === checked.data.name;
      const reply = (await call("POST", "/api/workflows/save", {
        project: project || null,
        to: target,
        replace,
        text: draft.text,
      })) as { workflow?: WorkflowRow };
      const saved = reply.workflow;
      const fresh = await read();
      const row = fresh?.workflows.find((each) => each.name === saved?.name) ?? saved ?? null;
      // Unless you went on to another one, or wrote more meanwhile.
      if (row && shown.current === draft) {
        shown.current = { ...draft, revision: 0 };
        const seen = view;
        open(row, fresh?.targets ?? list.targets);
        setView(seen);
        setRefused(checked.refused); // what was saved, as checked
        // The same one still: its canvas keeps the step you picked.
        setDraft((now) => now && { ...now, key: draft.key });
      } else if (row) {
        // Written on meanwhile: what is left to save is over the file as it is now.
        setDraft((now) => (now?.key === draft.key ? { ...now, original: row } : now));
      }
    } catch (failed) {
      setFailure(message(failed));
    } finally {
      setBusy(false);
    }
  }

  const targets = list?.targets ?? ["user"];

  if (page === "skills") {
    return (
      <div className="workflows" data-page="skills" data-stale={!running}>
        <SkillsPage
          key={project}
          project={project}
          starts={starts}
          page={page}
          onPage={setPage}
          onRole={(name) => {
            setRole({ name });
            setPage("roles");
          }}
        />
      </div>
    );
  }

  if (page === "roles") {
    return (
      <div className="workflows" data-page="roles" data-stale={!running}>
        <RolesPage
          project={project}
          state={state}
          starts={starts}
          page={page}
          onPage={setPage}
          show={role}
        />
      </div>
    );
  }

  if (draft !== null) {
    const { original } = draft;
    const place = placeOf(original);
    const edit = (data: Record<string, unknown>) =>
      setDraft(edited(draft, { data, text: patch(draft.text, data) }));
    return (
      <div className="workflows" data-page="editor" data-stale={!running}>
        <Side
          page={page}
          onPage={setPage}
          rows={[]}
          source={source}
          onSource={setSource}
          list={
            <List label="Your workflows">
              {listed(list?.workflows ?? [], "all", list?.default ?? "default").map((row) => (
                <ListRow
                  key={row.name}
                  title={workflowTitle(row.name)}
                  selected={row.name === original?.name}
                  onClick={() => row.name !== original?.name && open(row, targets)}
                />
              ))}
            </List>
          }
        />
        <section className="editor" aria-label="Workflow editor">
          <header>
            <button type="button" className="back" aria-label="All workflows" onClick={leave}>
              Workflows ›
            </button>
            <h2>{original ? workflowTitle(original.name) : "New workflow"}</h2>
            {(place ?? draft.from) != null && (
              <code title={original?.file}>{place ?? draft.from}</code>
            )}
            {original?.origin === "built-in" && <span className="workflow-tag">Built in</span>}
            <Segmented label="View" options={VIEWS} value={view} onChange={switchTo} />
            {original !== null && project !== "" && (
              <Button onClick={() => setTrying(true)}>
                <Icon name="run" size="sm" />
                Try on an issue
              </Button>
            )}
            <Button variant="primary" disabled={busy} onClick={() => void save()}>
              Save
            </Button>
          </header>
          {(failure !== null || refused !== null || (draft.notes ?? []).length > 0) && (
            <div className="editor-said">
              {failure !== null && (
                <p className="error" role="alert">
                  {failure}
                </p>
              )}
              {refused !== null && <p className="refused">A chat cannot start on it: {refused}</p>}
              <Notes notes={draft.notes ?? []} />
            </div>
          )}
          {view === "visual" ? (
            <WorkflowCanvas
              key={draft.key}
              schema={schema}
              data={draft.data}
              state={state}
              roles={roles}
              error={error}
              onChange={edit}
              onRoles={(name) => {
                setRole(name === undefined ? undefined : { name });
                setPage("roles");
              }}
            >
              <WorkflowSettings
                schema={schema}
                schemaError={schemaError}
                onRetry={readSchema}
                data={draft.data}
                error={error}
                targets={targets}
                target={target}
                onTarget={setTarget}
                onChange={edit}
                onDiscard={
                  draft.revision === 0
                    ? null
                    : () => {
                        dropPendingCheck();
                        shown.current = null; // not kept
                        if (original === null) leave();
                        else open(original, targets);
                      }
                }
              >
                {original !== null && project !== "" && (
                  <RunHistory project={project} workflow={original.name} state={state} />
                )}
              </WorkflowSettings>
            </WorkflowCanvas>
          ) : (
            <div className="yaml-view">
              {error !== null && (
                <p className="error" role="alert">
                  {error.field ? `${error.field}: ${error.message}` : error.message}
                </p>
              )}
              <textarea
                className="yaml"
                aria-label="YAML"
                spellCheck={false}
                value={draft.text}
                onChange={(event) => {
                  const text = event.target.value;
                  setDraft(edited(draft, { text, data: parse(text).data ?? draft.data }));
                }}
              />
            </div>
          )}
          {trying && original !== null && (
            <TryOnIssue
              project={project}
              workflow={original.name}
              unsaved={untried(draft)}
              onClose={() => setTrying(false)}
            />
          )}
        </section>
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
        onSource={setSource}
      >
        {current.length > 0 && (
          <>
            <h3 className="workflows-heading">Running now</h3>
            <Rows className="workflows-running" aria-label="Running now">
              {current.map((run) => (
                <li key={run.chat} title={run.place === null ? undefined : `Step ${run.place}`}>
                  <Dot pulses tone={run.waiting ? "waiting" : "working"} aria-hidden="true" />
                  <span className="workflows-running-title">{run.title}</span>
                  <span className="workflows-running-step">
                    {run.step === null ? workflowTitle(run.workflow) : titled(run.step)}
                    {run.waiting && <span className="ui-unseen">, waiting on you</span>}
                  </span>
                </li>
              ))}
            </Rows>
          </>
        )}
        <p className="workflows-about">
          Workflows are YAML files in <code>.agents/workflows/</code>, so they live with the code.
        </p>
      </Side>
      <WorkflowsLibrary
        list={list}
        source={source}
        project={project !== ""}
        error={loadError}
        onRetry={() => void read()}
        notes={<Notes notes={copyNotes} />}
        onOpen={(row) => open(row, targets)}
        onDuplicate={(row) => duplicate(row, targets)}
        copying={copying}
        onCopy={(row) => void copyTo(row, row.origin === "repo" ? null : project)}
        onNew={() => open(null, targets)}
        onImport={(file) => void importFile(file, targets)}
      />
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
