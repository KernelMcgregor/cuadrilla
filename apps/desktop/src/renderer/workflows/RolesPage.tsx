// The Roles page: the roles an agent of the folder can start with, and the one picked, to edit,
// save and duplicate. agentd reads and writes the files (core/role_editor.py): a role of the repo
// or yours is saved in place, and a built-in one as a copy that replaces it. What you wrote and
// did not save is kept, role by role, while the window's folder is open.

import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from "react";

import { problem } from "../chats/api";
import { modelName } from "../chats/models";
import { Button } from "../design/Button";
import { Empty } from "../design/Empty";
import { Field } from "../design/Field";
import { Icon } from "../design/Icon";
import { Markdown } from "../design/Markdown";
import { useDraft } from "../layout/drafts";
import { useInventory, type SkillRow } from "../skills/inventory";
import type { LiveState } from "../tasks/state";
import { copyName, listed, SOURCE_LABEL, workflowTitle, type Source } from "./library";
import {
  ADVISED,
  asRoleList,
  BLANK,
  fieldsOf,
  formOf,
  mistake,
  modelFamily,
  providerOf,
  roleTitle,
  setups,
  withSetup,
  type RoleForm,
  type RoleList,
  type RoleRow,
} from "./roles";
import { Side, type PageProps } from "./Side";
import { SkillPicker } from "./SkillPicker";
import type { Target } from "./workflows";

/** A role being made, which has no file yet, is kept as `+1`, `+2`: no role has such a name. */
const isNew = (key: string) => key.startsWith("+");

interface Edit {
  /** The role it was opened as, or duplicated from; null for a new one. */
  base: string | null;
  form: RoleForm;
  /** Where a role with no file of its own goes; null: the first place there is. */
  to: Target | null;
}

/** What an empty source says. */
const NONE: Record<Source, string> = {
  all: "Roles your agents can take show here.",
  "built-in": "The roles that come with the app show here.",
  repo: "Roles saved with this repo's code show here.",
  user: "Roles you save for all your folders show here.",
};

const TO: Record<Target, string> = { repo: "This repo", user: "Mine" };

export function RolesPage({
  project,
  state,
  starts,
  page,
  onPage,
  show,
}: PageProps & {
  project: string;
  state: LiveState | null;
  starts: number;
  /** The role to show, once: a new object shows it again. */
  show?: { name: string };
}) {
  const [list, setList] = useState<RoleList | null>(null);
  // Without it, a skill is typed whole.
  const { inventory } = useInventory(project, starts);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [source, setSource] = useDraft<Source>("roles:source", "all");
  /** The role picked, by name, or the key of one being made; null for the first. */
  const [chosen, setChosen] = useDraft<string | null>("roles:chosen", null);
  const [edits, setEdits] = useDraft<Record<string, Edit>>("roles:edits", {});
  const [errors, setErrors] = useState<{ of: string; said: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const latest = useRef(0);
  useEffect(() => {
    if (show === undefined) return;
    setSource("all");
    setChosen(show.name);
    // Only when asked: the drafts' setters are new with each render.
  }, [show]);

  const read = useCallback(async () => {
    // Only the last read counts: the folder is known once the live state comes.
    const ticket = ++latest.current;
    try {
      const query = project ? `?${new URLSearchParams({ project })}` : "";
      const next = asRoleList(await window.openfleet.agentd.call("GET", `/api/roles${query}`));
      if (ticket !== latest.current) return;
      if (next === null) throw new Error("The service sent no list of roles");
      setList(next);
      setLoadError(null);
    } catch (failure) {
      if (ticket === latest.current) setLoadError(problem(failure));
    }
  }, [project]);
  useEffect(() => {
    void read();
  }, [read, starts]);

  const rows = listed(list?.roles ?? [], source, "lead");
  const making = Object.keys(edits).filter(isNew);
  const row = rows.find((each) => each.name === chosen) ?? null;
  const picked =
    chosen !== null && making.includes(chosen) ? chosen : (row ?? rows[0])?.name;
  const shown = rows.find((each) => each.name === picked) ?? null;
  const targets = list?.targets ?? ["user"];

  const put = (key: string, edit: Edit | null) =>
    setEdits(({ [key]: _, ...others }) => (edit === null ? others : { ...others, [key]: edit }));

  function make(edit: Edit) {
    const key = `+${1 + Math.max(0, ...making.map((each) => Number(each.slice(1))))}`;
    put(key, edit);
    setChosen(key);
    setErrors(null);
  }

  async function save(key: string, edit: Edit, to: Target) {
    setSaving(true);
    setErrors(null);
    try {
      const { name, ...rest } = edit.form;
      await window.openfleet.agentd.call("POST", "/api/roles/save", {
        project: project || null,
        to,
        name: name.trim(),
        base: edit.base,
        fields: fieldsOf({ name, ...rest }),
      });
      // Read first, so that the saved role is there when its draft goes.
      await read();
      setSource((now) => (now === "all" ? now : to));
      if (isNew(key)) setChosen((now) => (now === key ? name.trim() : now));
      // What was written meanwhile stays, as an edit of the saved role.
      setEdits(({ [key]: now, ...others }) =>
        now === undefined || now.form === edit.form
          ? others
          : { ...others, [name.trim()]: { ...now, base: name.trim() } },
      );
    } catch (failure) {
      setErrors({ of: key, said: problem(failure) });
    } finally {
      setSaving(false);
    }
  }

  function fresh() {
    const blank = making.find((key) => edits[key].form === BLANK);
    if (blank === undefined) make({ base: null, form: BLANK, to: null });
    else setChosen(blank);
  }

  return (
    <>
      <Side
        page={page}
        onPage={onPage}
        rows={list?.roles ?? []}
        source={source}
        onSource={setSource}
      />
      <section className="workflows-main" aria-label="Roles">
        <header className="workflows-head">
          <h2>Roles</h2>
          <p>
            Saved agents with their own instructions. A workflow can require them, offer them to the
            builder, or let it make its own.
          </p>
          <Button variant="primary" disabled={list === null} onClick={fresh}>
            <Icon name="add" size="sm" />
            New role
          </Button>
        </header>
        {list === null && loadError !== null ? (
          <Empty
            icon="workflows"
            failed
            action={
              <Button variant="primary" onClick={() => void read()}>
                Try again
              </Button>
            }
          >
            {loadError}
          </Empty>
        ) : list === null ? (
          <div className="roles-body" aria-busy="true">
            <div className="roles-list">
              <p className="ui-unseen">
                Reading the roles…
              </p>
              {[0, 1, 2].map((n) => (
                <div key={n} className="role-card" data-loading aria-hidden="true">
                  <span />
                  <span />
                </div>
              ))}
            </div>
          </div>
        ) : picked === undefined ? (
          <Empty
            icon="workflows"
            action={
              <Button variant="primary" onClick={fresh}>
                Make a role
              </Button>
            }
          >
            {NONE[source]}
          </Empty>
        ) : (
          <div className="roles-body">
            <div className="roles-list">
              {loadError !== null && (
                <p className="error" role="alert">
                  {loadError}
                </p>
              )}
              <ul aria-label="Roles">
                {making.map((key) => (
                  <Card
                    key={key}
                    name={edits[key].form.name || "New role"}
                    model={edits[key].form.model}
                    description={edits[key].form.description}
                    selected={picked === key}
                    onPick={() => setChosen(key)}
                  />
                ))}
                {rows.map((each) => (
                  <Card
                    key={each.name}
                    {...each}
                    selected={picked === each.name}
                    onPick={() => setChosen(each.name)}
                  />
                ))}
              </ul>
              {list.problems.length > 0 && (
                <ul className="problems" aria-label="Roles that could not be read">
                  {list.problems.map((each) => (
                    <li key={each}>{each}</li>
                  ))}
                </ul>
              )}
            </div>
            <Detail
              key={picked}
              row={shown}
              edit={edits[picked] ?? { base: picked, form: formOf(shown as RoleRow), to: null }}
              changed={edits[picked] !== undefined}
              state={state}
              skills={inventory?.skills ?? []}
              targets={targets}
              error={errors?.of === picked ? errors.said : null}
              saving={saving}
              onEdit={(edit) => put(picked, edit)}
              onSave={(edit, to) => void save(picked, edit, to)}
              onDiscard={() => {
                put(picked, null);
                setChosen(null);
                setErrors(null);
              }}
              onDuplicate={(from) =>
                make({
                  base: from.name,
                  form: {
                    ...(edits[from.name]?.form ?? formOf(from)),
                    name: copyName(
                      from.name,
                      list.roles.map((each) => each.name),
                    ),
                  },
                  to: null,
                })
              }
            />
          </div>
        )}
      </section>
    </>
  );
}

function Card({
  name,
  model,
  description,
  selected,
  onPick,
}: Pick<RoleRow, "name" | "model" | "description"> & { selected: boolean; onPick(): void }) {
  return (
    <li>
      <button
        type="button"
        className="role-card"
        aria-current={selected ? "true" : undefined}
        onClick={onPick}
      >
        <span className="role-card-name">
          <strong>{roleTitle(name)}</strong>
          <span className="workflow-tag">{model === "" ? "default" : modelFamily(model)}</span>
        </span>
        <span className="role-card-description" title={description}>
          <Markdown text={description} inline links={false} />
        </span>
      </button>
    </li>
  );
}

function Detail({
  row,
  edit,
  changed,
  state,
  skills,
  targets,
  error,
  saving,
  onEdit,
  onSave,
  onDiscard,
  onDuplicate,
}: {
  /** null: the one being made. */
  row: RoleRow | null;
  edit: Edit;
  /** It has something not saved. */
  changed: boolean;
  state: LiveState | null;
  skills: readonly SkillRow[];
  targets: Target[];
  error: string | null;
  saving: boolean;
  onEdit(edit: Edit): void;
  onSave(edit: Edit, to: Target): void;
  onDiscard(): void;
  onDuplicate(row: RoleRow): void;
}) {
  const { form } = edit;
  const set = (change: Partial<RoleForm>) => onEdit({ ...edit, form: { ...form, ...change } });
  const said = error === null ? null : mistake(error);
  // A role with a file has no Name field to say it at.
  const wrong = said?.field === "name" && row !== null ? { ...said, field: null } : said;
  const errorOf = (field: keyof RoleForm) => (wrong?.field === field ? wrong.message : null);

  const claude = providerOf(state, ADVISED);
  const provider = providerOf(state, form.program);
  const options = setups(state, form);
  const advised = form.program === "" || form.program === ADVISED;
  const advisors = (claude?.models ?? []).map((model) => model.value);
  // Without a program of its own, the role may run on any: every effort there is.
  const efforts = [
    ...new Set(
      provider?.efforts ?? (state?.providers ?? []).flatMap((each) => each.efforts),
    ),
  ];
  // A role with a file stays where it is.
  const homeless = row === null || row.origin === "built-in";
  const to = homeless ? (edit.to ?? targets[0]) : (row.origin as Target);

  return (
    <form
      className="role"
      aria-label={row === null ? "New role" : roleTitle(row.name)}
      onSubmit={(event) => {
        event.preventDefault();
        onSave(edit, to);
      }}
    >
      <header>
        <h3>{row === null ? form.name || "New role" : roleTitle(row.name)}</h3>
        {row !== null && <span className="workflow-tag">{SOURCE_LABEL[row.origin]}</span>}
        {row === null ? (
          <Button onClick={onDiscard}>Discard</Button>
        ) : (
          <Button onClick={() => onDuplicate(row)}>Duplicate</Button>
        )}
        <Button
          variant="primary"
          type="submit"
          disabled={saving || (row?.origin === "built-in" && !changed)}
        >
          Save
        </Button>
      </header>
      {wrong !== null && wrong.field === null && (
        <p className="error" role="alert">
          {wrong.message}
        </p>
      )}
      {row === null && (
        <Field label="Name" error={errorOf("name")}>
          <input
            autoFocus
            spellCheck={false}
            value={form.name}
            onChange={(event) => set({ name: event.target.value })}
          />
        </Field>
      )}
      <div className="role-setup">
        <Pick
          label="Agent and model"
          error={errorOf("model")}
          value={String(
            options.findIndex(
              ([each]) => each.program === form.program && each.model === form.model,
            ),
          )}
          options={options.map(([, label], n) => [String(n), label])}
          onPick={(n) => onEdit({ ...edit, form: withSetup(state, form, options[Number(n)][0]) })}
        />
        <Pick
          label="Advisor"
          error={errorOf("advisor")}
          disabled={!advised}
          value={form.advisor}
          options={[
            ["", "None"],
            ...withOwn(advisors, form.advisor).map(
              (value): [string, string] => [value, modelName(claude, value)],
            ),
          ]}
          onPick={(advisor) => set({ advisor })}
        />
        <Pick
          label="Effort"
          error={errorOf("effort")}
          value={form.effort}
          options={[
            ["", "default"],
            ...withOwn(efforts, form.effort).map((value): [string, string] => [value, value]),
          ]}
          onPick={(effort) => set({ effort })}
        />
        {homeless && targets.length > 1 && (
          <Pick
            label="Save to"
            value={to}
            options={targets.map((target) => [target, TO[target]])}
            onPick={(target) => onEdit({ ...edit, to: target as Target })}
          />
        )}
      </div>
      <Field label="When to use it" error={errorOf("description")}>
        <input
          value={form.description}
          onChange={(event) => set({ description: event.target.value })}
        />
      </Field>
      <Field label="Instructions" error={errorOf("instructions")}>
        <textarea
          value={form.instructions}
          onChange={(event) => set({ instructions: event.target.value })}
        />
      </Field>
      <Field label="Files it may change" error={errorOf("owns")}>
        <input
          className="role-files"
          spellCheck={false}
          value={form.owns}
          onChange={(event) => set({ owns: event.target.value })}
        />
      </Field>
      <Field label="Tools and skills" error={errorOf("tools")}>
        <SkillPicker value={form.tools} skills={skills} onChange={(tools) => set({ tools })} />
      </Field>
      {row !== null && <About row={row} />}
    </form>
  );
}

const withOwn = (values: string[], own: string) =>
  own === "" || values.includes(own) ? values : [...values, own];

/** Which workflows name the role, and where it is saved. */
function About({ row }: { row: RoleRow }) {
  const used =
    row.used_by.length > 0 ? `Used by: ${row.used_by.map(workflowTitle).join(", ")}` : null;
  const saved =
    row.file === null
      ? null
      : `Saved in ${row.file}, ${row.origin === "repo" ? "so the team gets it with the code" : "for all your folders"}.`;
  const said = [used, saved].filter(Boolean).join(" · ");
  return said === "" ? null : <p className="role-about">{said}</p>;
}

/** A select as wide as what it shows. */
function Pick({
  label,
  error = null,
  value,
  options,
  disabled = false,
  onPick,
}: {
  label: string;
  error?: string | null;
  value: string;
  options: [value: string, text: string][];
  disabled?: boolean;
  onPick(value: string): void;
}): ReactElement {
  const id = useId();
  return (
    <div className="ui-field">
      <label htmlFor={id}>{label}</label>
      <span className="role-pick">
        <select
          id={id}
          value={value}
          disabled={disabled}
          aria-invalid={error === null ? undefined : true}
          aria-describedby={error === null ? undefined : `${id}-error`}
          onChange={(event) => onPick(event.target.value)}
        >
          {options.map(([each, text]) => (
            <option key={each} value={each}>
              {text}
            </option>
          ))}
        </select>
      </span>
      {error !== null && (
        <p id={`${id}-error`} className="ui-field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
