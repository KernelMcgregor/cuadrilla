// The inspector with no step picked: the workflow itself. Its name, what it is for and where it is
// saved, its team and models from the file's schema, and its runs in the window's folder.

import type { ReactNode } from "react";

import { Button } from "../design/Button";
import { Field } from "../design/Field";
import { Icon } from "../design/Icon";
import { Menu } from "../design/Menu";
import type { Data } from "./graph";
import { Choice, Fold, WORDED } from "./Inspector";
import { SOURCE_LABEL } from "./library";
import { SchemaFields, type FieldError, type FormExtras } from "./SchemaForm";
import { errorAt, type Schema } from "./schema";
import type { Target } from "./workflows";

const SHOWN = ["name", "description", "steps", "end"];
const EXTRAS: FormExtras = {
  ...WORDED,
  hidden: (path) => path.length === 1 && SHOWN.includes(String(path[0])),
};

export function WorkflowSettings({
  schema,
  schemaError,
  onRetry,
  data,
  error,
  targets,
  target,
  onTarget,
  onChange,
  onDiscard,
  children,
}: {
  /** null: not read yet, or `schemaError`. */
  schema: Schema | null;
  schemaError: string | null;
  onRetry(): void;
  data: Data;
  error: FieldError | null;
  targets: readonly Target[];
  target: Target;
  onTarget(target: Target): void;
  onChange(data: Data): void;
  /** Drops what was not saved; null when there is nothing. */
  onDiscard: (() => void) | null;
  /** Its runs. */
  children: ReactNode;
}) {
  const text = (key: string) => (typeof data[key] === "string" ? data[key] : "");
  const errorOf = (key: string) => (errorAt(error?.field, [key]) ? (error?.message ?? null) : null);
  const inTeam =
    error !== null && error.field !== "" && !SHOWN.includes(error.field.split(".")[0]);
  return (
    <>
      <header>
        <Icon name="workflows" />
        <h3>Workflow</h3>
        {onDiscard !== null && (
          <Menu
            label="More for the workflow"
            items={[["Discard changes", onDiscard, undefined, { danger: true }]]}
          />
        )}
      </header>
      <Field label="Name" error={errorOf("name")}>
        <input
          autoFocus={text("name") === ""}
          spellCheck={false}
          value={text("name")}
          onChange={(event) => onChange({ ...data, name: event.target.value })}
        />
      </Field>
      <Field label="When to use it" error={errorOf("description")}>
        <textarea
          value={text("description")}
          onChange={(event) => onChange({ ...data, description: event.target.value })}
        />
      </Field>
      <Choice
        label="Save to"
        value={target}
        options={targets.map((each) => [each, SOURCE_LABEL[each]] as const)}
        onPick={(next) => onTarget(next as Target)}
      />
      {schemaError !== null ? (
        <div className="error" role="alert">
          <p>{schemaError}</p>
          <Button onClick={onRetry}>Try again</Button>
        </div>
      ) : (
        schema !== null && (
          <Fold title="Team and models" open={inTeam}>
            <SchemaFields
              root={schema}
              schema={schema}
              value={data}
              path={[]}
              error={error}
              onChange={onChange}
              extras={EXTRAS}
            />
          </Fold>
        )
      )}
      {children}
    </>
  );
}
