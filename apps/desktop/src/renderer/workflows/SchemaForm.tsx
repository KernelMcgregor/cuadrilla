// A form generated from a JSON Schema (schema.ts): a field per property, its kind from the
// schema. An optional field can be left unset ("default"), so the file holds only what was
// chosen; an optional section left empty leaves the file. A map (the workflow's `roles`) lists
// its entries with a remove button, except the required ones, and adds one by name. agentd's
// error is shown at the field it names. `SchemaFields` is the same fields for one part of the
// file, as the visual editor's inspector shows them.

import { createContext, useContext, useId, useState, type ReactNode } from "react";

import { applied, dotted, errorAt, kindOf, resolve, type Path, type Schema } from "./schema";

export interface FieldError {
  field: string;
  message: string;
}

interface FormProps {
  schema: Schema;
  value: Record<string, unknown>;
  onChange(value: Record<string, unknown>): void;
  error: FieldError | null;
}

/** What the fields of one part may change: a control for a field the form has none for (the
 * inspector edits a step's conditions as YAML), and the fields it leaves out. */
export interface FormExtras {
  other?(props: { id: string; value: unknown; onChange(value: unknown): void }): ReactNode;
  hidden?(path: Path): boolean;
}

const Extras = createContext<FormExtras>({});

interface FieldsProps extends FormProps {
  /** The whole file's schema, for its `$ref`s. */
  root: Schema;
  /** Where `value` is in the file, for agentd's error. */
  path: Path;
  extras?: FormExtras;
}

/** The fields of the object at `path`; an empty one is passed on as `{}`. */
export function SchemaFields({ root, schema, value, path, onChange, error, extras }: FieldsProps) {
  return (
    <Extras.Provider value={extras ?? {}}>
      <div className="schema-form">
        <Properties
          root={root}
          schema={schema}
          value={value}
          path={path}
          error={error}
          onChange={(next) => onChange((next ?? {}) as Record<string, unknown>)}
        />
      </div>
    </Extras.Provider>
  );
}

export function SchemaForm({ schema, value, onChange, error }: FormProps) {
  return (
    <div className="schema-form">
      <Properties
        root={schema}
        schema={schema}
        value={value}
        path={[]}
        error={error}
        onChange={(next) => onChange((next ?? {}) as Record<string, unknown>)}
      />
    </div>
  );
}

interface NodeProps {
  root: Schema;
  schema: Schema;
  value: unknown;
  path: Path;
  error: FieldError | null;
  onChange(value: unknown): void;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The fields of an object's properties, each set or unset in `value`. */
function Properties({ root, schema: given, value, path, error, onChange }: NodeProps) {
  const current = isObject(value) ? value : {};
  const schema = applied(given, current);
  const required = new Set(schema.required ?? []);
  const { hidden } = useContext(Extras);
  const set = (key: string, next: unknown) => {
    const copy = { ...current };
    if (next === undefined) delete copy[key];
    else copy[key] = next;
    // An optional section left with nothing set goes; the root always stays.
    onChange(path.length > 0 && Object.keys(copy).length === 0 ? undefined : copy);
  };
  return (
    <>
      {Object.entries(schema.properties ?? {})
        .filter(([key]) => !hidden?.([...path, key]))
        .map(([key, child]) => (
          <Field
            key={key}
            root={root}
            name={key}
            schema={resolve(root, child)}
            required={required.has(key)}
            value={current[key]}
            path={[...path, key]}
            error={error}
            onChange={(next) => set(key, next)}
          />
        ))}
    </>
  );
}

interface FieldProps extends NodeProps {
  name: string;
  required: boolean;
}

function Field(props: FieldProps) {
  const { name, schema, required, value, path, error, onChange } = props;
  const id = useId();
  const { other } = useContext(Extras);
  const kind = kindOf(schema);
  const hint = schema.description;
  const mistake = errorAt(error?.field, path, kind === "object" || kind === "map") ? error : null;
  const shown = mistake && <FieldMessage>{mistake.message}</FieldMessage>;

  if (kind === "object" || kind === "map") {
    return (
      <fieldset className="section" data-field={dotted(path)} aria-invalid={mistake !== null}>
        <legend>{name}</legend>
        {hint && <p className="hint">{hint}</p>}
        {shown}
        {kind === "object" ? (
          <Properties {...props} />
        ) : (
          <MapEntries {...props} />
        )}
      </fieldset>
    );
  }

  let control: ReactNode;
  const unset = required ? null : <option value="">(default)</option>;
  if (kind === "enum") {
    control = (
      <select
        id={id}
        value={value === undefined ? "" : String(value)}
        onChange={(event) =>
          onChange(
            event.target.value === ""
              ? undefined
              : schema.enum?.find((option) => String(option) === event.target.value),
          )
        }
      >
        {unset}
        {(schema.enum ?? []).map((option) => (
          <option key={String(option)} value={String(option)}>
            {String(option)}
          </option>
        ))}
      </select>
    );
  } else if (kind === "boolean") {
    control = (
      <select
        id={id}
        value={value === undefined ? "" : value ? "true" : "false"}
        onChange={(event) =>
          onChange(event.target.value === "" ? undefined : event.target.value === "true")
        }
      >
        {unset}
        <option value="true">yes</option>
        <option value="false">no</option>
      </select>
    );
  } else if (kind === "integer") {
    control = (
      <IntegerInput
        id={id}
        value={typeof value === "number" ? value : undefined}
        min={schema.minimum}
        max={schema.maximum}
        onChange={onChange}
      />
    );
  } else if (kind === "list") {
    control = (
      <ListInput
        id={id}
        value={Array.isArray(value) ? value.map(String) : undefined}
        onChange={onChange}
      />
    );
  } else if (kind === "string") {
    const long = (schema.maxLength ?? 0) > 200;
    const text = typeof value === "string" ? value : "";
    const change = (next: string) => onChange(next === "" && !required ? undefined : next);
    control = long ? (
      <textarea id={id} rows={3} value={text} onChange={(event) => change(event.target.value)} />
    ) : (
      <input
        id={id}
        value={text}
        pattern={schema.pattern}
        maxLength={schema.maxLength}
        onChange={(event) => change(event.target.value)}
      />
    );
  } else if (other) {
    control = other({ id, value, onChange });
  } else {
    control = (
      <code id={id} className="unsupported">
        {JSON.stringify(value ?? null)} (edit it in the Visual or YAML view)
      </code>
    );
  }

  return (
    <div className="field" data-field={dotted(path)} aria-invalid={mistake !== null}>
      <label htmlFor={id}>
        {name}
        {required && <span className="required" title="Required"> *</span>}
      </label>
      {control}
      {hint && <p className="hint">{hint}</p>}
      {shown}
    </div>
  );
}

function FieldMessage({ children }: { children: ReactNode }) {
  return (
    <p className="field-error" role="alert">
      {children}
    </p>
  );
}

/** A map's entries, each a section of the value schema, with remove and add. */
function MapEntries({ root, schema, value, path, error, onChange }: FieldProps) {
  const entries = isObject(value) ? value : {};
  const entrySchema = resolve(root, schema.additionalProperties as Schema);
  const required = new Set(schema.required ?? []);
  const [adding, setAdding] = useState("");
  const pattern = schema.propertyNames?.pattern;
  const fresh = adding.trim();
  const valid =
    fresh !== "" && !(fresh in entries) && (!pattern || new RegExp(pattern).test(fresh));

  const set = (key: string, next: unknown) => {
    const copy = { ...entries };
    if (next === undefined) delete copy[key];
    else copy[key] = next;
    onChange(copy);
  };

  return (
    <>
      {Object.keys(entries).map((key) => (
        <fieldset key={key} className="entry" data-field={dotted([...path, key])} aria-label={key}>
          <legend>{key}</legend>
          {errorAt(error?.field, [...path, key], true) && error && (
            <FieldMessage>{error.message}</FieldMessage>
          )}
          <Properties
            root={root}
            schema={entrySchema}
            value={entries[key]}
            path={[...path, key]}
            error={error}
            // An entry stays even with nothing set: a role with every default.
            onChange={(next) => set(key, next ?? {})}
          />
          {!required.has(key) && (
            <button type="button" onClick={() => set(key, undefined)}>
              Remove {key}
            </button>
          )}
        </fieldset>
      ))}
      <div className="add-entry">
        <input
          aria-label={`New ${path.at(-1) ?? "entry"} name`}
          value={adding}
          placeholder="name"
          onChange={(event) => setAdding(event.target.value)}
        />
        <button
          type="button"
          disabled={!valid}
          onClick={() => {
            set(fresh, {});
            setAdding("");
          }}
        >
          Add
        </button>
      </div>
    </>
  );
}

function IntegerInput(props: {
  id: string;
  value: number | undefined;
  min?: number;
  max?: number;
  onChange(value: unknown): void;
}) {
  const { id, value, min, max, onChange } = props;
  return (
    <input
      id={id}
      type="number"
      step={1}
      min={min}
      max={max}
      value={value === undefined ? "" : value}
      placeholder="(default)"
      onChange={(event) => {
        const text = event.target.value;
        // A number out of bounds still goes to agentd, which says why it is refused.
        onChange(text === "" ? undefined : Number.isInteger(Number(text)) ? Number(text) : text);
      }}
    />
  );
}

/** A list of strings as comma-separated text; the text is kept while it is typed. */
function ListInput(props: { id: string; value: string[] | undefined; onChange(v: unknown): void }) {
  const { id, value, onChange } = props;
  const [text, setText] = useState(value?.join(", ") ?? "");
  return (
    <input
      id={id}
      value={text}
      placeholder="(default) a, b, c"
      onChange={(event) => {
        setText(event.target.value);
        const items = event.target.value
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item !== "");
        onChange(items.length === 0 ? undefined : items);
      }}
    />
  );
}
