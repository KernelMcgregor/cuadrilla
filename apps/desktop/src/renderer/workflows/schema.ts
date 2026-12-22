// The part of JSON Schema (2020-12) the workflow editor generates its form from
// (services/agentd/src/agentd/schemas/workflow.schema.json): objects with properties, maps
// (`additionalProperties` with a schema), enums, booleans, integers with bounds, strings with a
// pattern, string lists, `$ref` to `#/$defs/…`, and `allOf` entries whose `if` asks only whether
// fields are there (a workflow without `steps` needs `roles` and its lead). Pure functions over
// plain data.

export interface Schema {
  $ref?: string;
  $defs?: Record<string, Schema>;
  title?: string;
  description?: string;
  type?: string;
  enum?: unknown[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  propertyNames?: { pattern?: string };
  items?: Schema;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  allOf?: Schema[];
  if?: Schema;
  then?: Schema;
  else?: Schema;
  not?: Schema;
}

export type Path = (string | number)[];

/** Whether `test`, a schema that asks only which fields are there (`required`, or `not` of
 * one), holds for `value`; null for a test of anything else. */
function holds(test: Schema, value: Record<string, unknown>): boolean | null {
  if (test.not) {
    const inner = holds(test.not, value);
    return inner === null ? null : !inner;
  }
  const keys = Object.keys(test);
  if (keys.length !== 1 || !test.required) return null;
  return test.required.every((key) => key in value);
}

/** The object schema with its `allOf` conditions applied to `value`: each branch that holds
 * adds its `required` fields, and its properties' `required` to theirs. A condition it cannot
 * read adds nothing. */
export function applied(schema: Schema, value: Record<string, unknown>): Schema {
  let required = [...(schema.required ?? [])];
  const properties = { ...schema.properties };
  for (const entry of schema.allOf ?? []) {
    const result = entry.if ? holds(entry.if, value) : null;
    const branch = result === null ? undefined : result ? entry.then : entry.else;
    if (!branch) continue;
    required = [...required, ...(branch.required ?? [])];
    for (const [key, extra] of Object.entries(branch.properties ?? {})) {
      const base = properties[key];
      if (!base || !extra.required) continue;
      properties[key] = { ...base, required: [...(base.required ?? []), ...extra.required] };
    }
  }
  return { ...schema, required, properties };
}

/** The schema itself, or the definition its `$ref` names (refs nest). */
export function resolve(root: Schema, schema: Schema): Schema {
  let current = schema;
  for (let depth = 0; current.$ref && depth < 16; depth += 1) {
    const name = /^#\/\$defs\/(.+)$/.exec(current.$ref)?.[1];
    const target = name ? root.$defs?.[name] : undefined;
    if (!target) break;
    // Keys beside the $ref (a description) win over the definition's.
    const { $ref: _ref, ...beside } = current;
    current = { ...target, ...beside };
  }
  return current;
}

export type Kind = "enum" | "boolean" | "integer" | "string" | "list" | "object" | "map" | "other";

export function kindOf(schema: Schema): Kind {
  if (schema.enum) return "enum";
  if (schema.type === "boolean") return "boolean";
  if (schema.type === "integer" || schema.type === "number") return "integer";
  if (schema.type === "string") return "string";
  if (schema.type === "array" && schema.items?.type === "string") return "list";
  if (schema.type === "object" && schema.properties) return "object";
  if (schema.type === "object" && typeof schema.additionalProperties === "object") return "map";
  return "other";
}

/** How a field's path is written in agentd's messages: `roles.lead.model`. */
export const dotted = (path: Path): string => path.join(".");

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function getIn(value: unknown, path: Path): unknown {
  let current = value;
  for (const key of path) {
    if (!isObject(current) && !Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[key as string];
  }
  return current;
}

/** A copy of `value` with `next` at `path`; `undefined` removes the key. */
export function setIn(value: unknown, path: Path, next: unknown): unknown {
  if (path.length === 0) return next;
  const [key, ...rest] = path;
  const base = isObject(value) ? { ...value } : {};
  const child = setIn(base[key as string], rest, next);
  if (child === undefined) delete base[key as string];
  else base[key as string] = child;
  return base;
}

/** Whether agentd's error is about this field or a part of it (`roles.lead.tools.0`). */
export function errorAt(field: string | null | undefined, path: Path, exact = false): boolean {
  if (field === null || field === undefined || field === "") return false;
  const here = dotted(path);
  return field === here || (!exact && field.startsWith(`${here}.`));
}
