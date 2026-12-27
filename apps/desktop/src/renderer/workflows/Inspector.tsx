// Beside the canvas, the step picked on it (docs/design/13-workflow-editor.png): what runs an
// agent and the sub-agents it may start, then every other field of the step from the file's
// schema. A gate, parallel steps, a branch and the end have the schema's fields alone. Its menu
// moves and removes the step.

import { useId, useState, type ReactNode } from "react";
import { parse as parseYaml, stringify } from "yaml";

import { Avatar } from "../design/Avatar";
import { Field } from "../design/Field";
import { Icon, type IconName } from "../design/Icon";
import { Markdown } from "../design/Markdown";
import { Menu, type MenuItem } from "../design/Menu";
import type { LiveState } from "../tasks/state";
import {
  definitionOf,
  disconnect,
  idsOf,
  isObject,
  moveStep,
  putIn,
  removeStep,
  renameStep,
  stepOf,
  stepsOf,
  withoutSubAgents,
  type Data,
  type GraphNode,
} from "./graph";
import { titled } from "./library";
import { modelFamily, setupOf, setups, type RoleRow, type Setup } from "./roles";
import { SchemaFields, type FieldError, type FormExtras } from "./SchemaForm";
import { errorAt, getIn, resolve, type Path, type Schema } from "./schema";

/** What the file's keys are called; any other as it is written. */
const WORDS: Record<string, string> = {
  output: "File it hands over",
  results: "Verdicts it may give",
  back_to: "Back to",
  max_rounds: "At most, in rounds",
  fresh_context: "Start each round afresh",
  caps: "Limits",
  done_means: "Done means",
  add: "Checks it adds",
  skip: "Checks it leaves out",
  minutes: "Minutes",
  cost_usd: "Cost in dollars",
  read_only: "Read-only",
  owns: "Files it may change",
  show: "File it shows",
  ask: "Question",
  timeout: "When you don't answer",
  action: "What it does",
  when: "Only if",
  wait: "Waits for",
  allow_weaker_lead: "Allow a weaker lead",
  max_subagents: "At most, in sub-agents",
};
const CHOICES: Record<string, string> = {
  ask: "Ask you",
  xhigh: "Extra high",
  all: "All of them",
  first: "The first that passes",
  merge: "Merge into base",
  none: "Nothing",
  types: "Type check",
  owner: "Your OK",
};
/** What the fields call the file's keys and choices. */
export const WORDED: Pick<FormExtras, "word" | "choice"> = {
  word: (key) => WORDS[key] ?? titled(key),
  choice: (option) => CHOICES[option] ?? titled(option),
};

interface InspectorProps {
  /** null: not read yet. */
  schema: Schema | null;
  data: Data;
  state: LiveState | null;
  roles: readonly RoleRow[];
  error: FieldError | null;
  node: GraphNode;
  icon: IconName | null;
  onChange(data: Data, select?: string | null): void;
  /** Adds a branch after the step. */
  onBranch(): void;
  onRoles(name?: string): void;
}

export function Inspector(props: InspectorProps) {
  const { schema, data, state, roles, error, node, icon, onChange, onRoles } = props;
  const path = node.path as Path;
  const value = (getIn(data, path) ?? {}) as Data;
  const agent = isObject(value.agent) ? value.agent : null;
  const set = (at: Path, next: unknown) => onChange(putIn(data, [...path, ...at], next) as Data);

  function edit(next: Data) {
    const gone = path[0] === "end" && Object.keys(next).length === 0;
    onChange(putIn(data, path, gone ? undefined : next) as Data);
  }

  const definition = definitionOf(node);
  const id = typeof value.id === "string" ? value.id : null;
  const name = id !== null && (
    <StepName
      key={id}
      id={id}
      taken={[...idsOf(data)]}
      error={errorAt(error?.field, [...path, "id"]) ? (error?.message ?? null) : null}
      // Every reference to the step takes the new name, and the step stays picked.
      onRename={(to) =>
        onChange(renameStep(data, id, to), node.kind === "inner" ? node.id : `step:${to}`)
      }
    />
  );
  const fields = schema !== null && definition !== null && schema.$defs?.[definition] && (
    <SchemaFields
      root={schema}
      schema={resolve(schema, schema.$defs[definition])}
      value={value}
      path={path}
      error={error}
      onChange={edit}
      extras={EXTRAS}
    />
  );
  return (
    <>
      <header>
        {node.look !== undefined && <Avatar name={node.label} look={node.look} />}
        {icon !== null && <Icon name={icon} />}
        <h3>{node.label}</h3>
        <StepMenu {...props} />
      </header>
      {agent === null ? (
        <>
          {name}
          {fields}
        </>
      ) : (
        <>
          <RunsWith
            state={state}
            now={setupOf(data, roles, agent)}
            own={typeof agent.program === "string" || typeof agent.model === "string"}
            onPick={(setup) => {
              const { program: _program, model: _model, ...rest } = agent;
              const next = { ...rest, ...(setup?.program && { program: setup.program }) };
              set(["agent"], { ...next, ...(setup?.model && { model: setup.model }) });
            }}
          />
          {isObject(agent.sub_agents) && (
            <SubAgents
              name={node.label}
              sub={agent.sub_agents}
              roles={roles}
              inFile={isObject(data.roles) ? Object.keys(data.roles) : []}
              error={errorAt(error?.field, [...path, "agent", "sub_agents"]) ? error : null}
              onChange={(next) => set(["agent", "sub_agents"], next)}
              onRoles={onRoles}
            />
          )}
          <Fold
            title="Instructions and more"
            open={
              error !== null &&
              errorAt(error.field, path) &&
              !errorAt(error.field, [...path, "agent", "sub_agents"])
            }
          >
            {name}
            {fields}
          </Fold>
        </>
      )}
    </>
  );
}

/** The step's id, taken once it is written: on the way it could be another step's, whose
 *  references would then follow it. */
function StepName({
  id,
  taken,
  error,
  onRename,
}: {
  id: string;
  taken: readonly string[];
  error: string | null;
  onRename(to: string): void;
}) {
  const [text, setText] = useState(id);
  const to = text.trim();
  const refused = to !== id && taken.includes(to) ? "Another step has this name." : null;
  const take = () => {
    if (to === "") setText(id);
    else if (to !== id && refused === null) onRename(to);
  };
  return (
    <Field label="Step name" error={refused ?? error}>
      <input
        value={text}
        spellCheck={false}
        onChange={(event) => setText(event.target.value)}
        onBlur={take}
        onKeyDown={(event) => event.key === "Enter" && take()}
      />
    </Field>
  );
}

/** Fields under a line that opens them; opened too when a mistake is in them. */
export function Fold({
  title,
  open,
  children,
}: {
  title: string;
  open: boolean;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState(open);
  return (
    <details
      className="fold"
      open={opened || open}
      onToggle={(event) => setOpened(event.currentTarget.open)}
    >
      <summary>
        <Icon name="collapsed" size="sm" />
        {title}
      </summary>
      {(opened || open) && children}
    </details>
  );
}

function StepMenu({ data, node, onChange, onBranch }: InspectorProps) {
  const id = node.kind === "end" || node.kind === "ask" ? null : stepOf(node.id);
  const steps = stepsOf(data);
  const step = steps.find((each) => each.id === id);
  if (id === null || step === undefined) return null;
  const agent = isObject(step.agent) ? step.agent : {};
  const items: (MenuItem | false)[] = [
    steps[0].id !== id && ["Move earlier", () => onChange(moveStep(data, id, -1))],
    steps.at(-1)?.id !== id && ["Move later", () => onChange(moveStep(data, id, 1))],
    ["Add a branch after it", onBranch],
    isObject(agent.sub_agents) && [
      "Remove its sub-agents",
      () => onChange(withoutSubAgents(data, id)),
    ],
    isObject(step.loop) && ["Remove its loop", () => onChange(disconnect(data, `loop:${id}`))],
    steps.length > 1 && [
      "Remove step",
      () => onChange(removeStep(data, id), null),
      undefined,
      { danger: true },
    ],
  ];
  return <Menu label={`More for ${node.label}`} items={items.filter((item) => item !== false)} />;
}

/** A select drawn as the design's: its own arrow, and the label over it. */
export function Choice({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: string;
  options: readonly (readonly [value: string, text: string])[];
  onPick(value: string): void;
}) {
  return (
    <label className="choice">
      {label}
      <span>
        <select value={value} onChange={(event) => onPick(event.target.value)}>
          {options.map(([each, text]) => (
            <option key={each} value={each}>
              {text}
            </option>
          ))}
        </select>
      </span>
    </label>
  );
}

function RunsWith({
  state,
  now,
  own,
  onPick,
}: {
  state: LiveState | null;
  now: Setup;
  /** The step says it itself. */
  own: boolean;
  /** null: what its role says. */
  onPick(setup: Setup | null): void;
}) {
  const [, ...options] = setups(state, now);
  const at = options.findIndex(([{ program, model }]) => program === now.program && model === now.model);
  return (
    <Choice
      label="Agent and model"
      value={at < 0 ? "" : String(at)}
      options={[
        ...(own || at < 0 ? [["", "As its role says"] as const] : []),
        ...options.map(([, text], n) => [String(n), text] as const),
      ]}
      onPick={(n) => onPick(n === "" ? null : options[Number(n)][0])}
    />
  );
}

const MOST = 8;

function SubAgents({
  name,
  sub,
  roles,
  inFile,
  error,
  onChange,
  onRoles,
}: {
  /** The step's agent, as the node calls it. */
  name: string;
  sub: Data;
  roles: readonly RoleRow[];
  /** The roles the workflow itself sets. */
  inFile: readonly string[];
  error: FieldError | null;
  onChange(sub: Data): void;
  onRoles(name?: string): void;
}) {
  const group = useId();
  const listed = Array.isArray(sub.roles) ? sub.roles.map(String) : [];
  const most = typeof sub.max_at_once === "number" ? sub.max_at_once : null;
  const from = String(sub.from);
  // A lead may not be started: it would start agents the step does not name.
  const known = [...new Set([...roles.map((role) => role.name), ...inFile, ...listed])].filter(
    (role) => role !== "lead",
  );
  const kinds = [
    ["roles", "Only these roles", `The ${name.toLowerCase()} picks from the list below`],
    ["roles_and_own", "These roles, plus its own", "It may add agents and write their instructions"],
    ["own", `${name} decides`, "No list; it makes every agent itself"],
  ];
  const withRoles = (next: string[]) => {
    const { roles: _roles, ...rest } = sub;
    onChange(next.length > 0 ? { ...rest, roles: next } : rest);
  };
  return (
    <>
      <fieldset className="kinds">
        <legend>Sub-agents</legend>
        {kinds.map(([kind, title, detail]) => (
          <label key={kind}>
            <input
              type="radio"
              name={group}
              checked={from === kind}
              onChange={() => {
                const { roles: _roles, ...rest } = sub;
                onChange(kind === "own" ? { ...rest, from: kind } : { ...sub, from: kind });
              }}
            />
            <span>
              {title}{" "}
              <small>{detail}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {error !== null && (
        <p className="error" role="alert">
          {error.message}
        </p>
      )}
      {from !== "own" && (
        <section className="can-use">
          <h4>Saved roles it can use</h4>
          {listed.length > 0 && (
            <ul>
              {listed.map((role) => (
                <li key={role}>
                  <button type="button" onClick={() => onRoles(role)}>
                    <strong>{role}</strong>{" "}
                    <span>{aboutRole(roles.find((each) => each.name === role))}</span>
                    <Icon name="collapsed" size="sm" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p>
            <Menu
              label="Add role"
              text="+ Add role"
              items={known.map((role) => [
                role,
                () =>
                  withRoles(
                    listed.includes(role) ? listed.filter((each) => each !== role) : [...listed, role],
                  ),
                listed.includes(role),
              ])}
            />
            {" · "}
            <button type="button" onClick={() => onRoles()}>
              Manage roles
            </button>
          </p>
        </section>
      )}
      <Choice
        label="At most at once"
        value={most === null ? "" : String(most)}
        options={[
          ["", "Default"],
          ...[...new Set([...Array.from({ length: MOST }, (_, n) => n + 1), ...(most === null ? [] : [most])])]
            .sort((one, other) => one - other)
            .map((n) => [String(n), String(n)] as const),
        ]}
        onPick={(n) => {
          const { max_at_once: _most, ...rest } = sub;
          onChange(n === "" ? rest : { ...rest, max_at_once: Number(n) });
        }}
      />
    </>
  );
}

/** A saved role in a few words: its model, and the first files it owns or what it is for. */
function aboutRole(role: RoleRow | undefined): ReactNode {
  if (role === undefined) return "";
  const model = role.model === "" ? "" : modelFamily(role.model);
  const files = role.owns[0] ?? "";
  return (
    <>
      {model}
      {model !== "" && (files || role.description) && " · "}
      {files || <Markdown text={role.description} inline links={false} />}
    </>
  );
}

const EXTRAS: FormExtras = {
  ...WORDED,
  other: ({ id, value, onChange }) => <FlowInput id={id} value={value} onChange={onChange} />,
  // What the inspector has a control for, and a parallel step's steps, edited on their nodes.
  hidden: (path: Path) =>
    path.at(-1) === "id" ||
    (path.at(-2) === "agent" && ["program", "model", "sub_agents"].includes(String(path.at(-1)))) ||
    (path.at(-1) === "steps" && path.at(-2) === "parallel"),
};

/** A value the form has no control for (conditions, a branch's cases) as one line of YAML. */
function FlowInput(props: { id: string; value: unknown; onChange(value: unknown): void }) {
  const { id, value, onChange } = props;
  const written = (shown: unknown) =>
    shown === undefined
      ? ""
      : stringify(shown, {
          collectionStyle: "flow",
          flowCollectionPadding: false,
          lineWidth: 0,
        }).trim();
  const [text, setText] = useState(written(value));
  const [wrong, setWrong] = useState(false);
  return (
    <input
      id={id}
      className="flow-yaml"
      value={text}
      placeholder="[checks_pass, {max_changed_lines: 400}]"
      aria-invalid={wrong}
      spellCheck={false}
      onChange={(event) => {
        setText(event.target.value);
        if (event.target.value.trim() === "") {
          setWrong(false);
          onChange(undefined);
          return;
        }
        try {
          const read: unknown = parseYaml(event.target.value);
          setWrong(false);
          onChange(read);
        } catch {
          setWrong(true);
        }
      }}
    />
  );
}
