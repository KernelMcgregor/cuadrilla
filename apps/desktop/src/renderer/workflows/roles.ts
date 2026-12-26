// Roles as agentd's `/api/roles` gives them (services/agentd/src/agentd/core/role_editor.py), and
// as the Roles page's form holds them.

import { modelName } from "../chats/models";
import type { LiveState, ProviderView } from "../tasks/state";
import type { Origin, Target } from "./workflows";

/** What a save sends; "" and an empty list are not set. */
export interface RoleFields {
  description: string;
  instructions: string;
  program: string;
  model: string;
  advisor: string;
  effort: string;
  owns: string[];
  tools: string[];
  skills: string[];
}

export interface RoleRow extends RoleFields {
  name: string;
  origin: Origin;
  /** From the repo's root, or with ~; null for a built-in one. */
  file: string | null;
  /** The workflows that name it. */
  used_by: string[];
}

export interface RoleList {
  roles: RoleRow[];
  /** Why each role that can't be used can't. */
  problems: string[];
  targets: Target[];
}

/** The form: its lists as the text you edit. */
export interface RoleForm {
  name: string;
  description: string;
  instructions: string;
  program: string;
  model: string;
  advisor: string;
  effort: string;
  owns: string;
  /** `Read, Edit · skills: a11y-review`. */
  tools: string;
}

/** The only program with an advisor. */
export const ADVISED = "claude";

export function asRoleList(raw: unknown): RoleList | null {
  const body = raw as Partial<RoleList> | null;
  if (typeof body !== "object" || body === null || !Array.isArray(body.roles)) return null;
  return {
    roles: body.roles,
    problems: Array.isArray(body.problems) ? body.problems : [],
    targets: Array.isArray(body.targets) ? body.targets : ["user"],
  };
}

const items = (text: string) =>
  text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

export function toolsText(tools: string[], skills: string[]): string {
  const named = skills.length > 0 ? `skills: ${skills.join(", ")}` : "";
  return [tools.join(", "), named].filter(Boolean).join(" · ");
}

export function readTools(text: string): { tools: string[]; skills: string[] } {
  const [tools, ...skills] = text.split(/\s*·?\s*\bskills\s*:/i);
  return { tools: items(tools), skills: items(skills.join(",")) };
}

export const BLANK: RoleForm = {
  name: "",
  description: "",
  instructions: "",
  program: "",
  model: "",
  advisor: "",
  effort: "",
  owns: "",
  tools: "",
};

export function formOf(row: RoleRow): RoleForm {
  const { name, description, instructions, program, model, advisor, effort } = row;
  return {
    ...{ name, description, instructions, program, model, advisor, effort },
    owns: row.owns.join(", "),
    tools: toolsText(row.tools, row.skills),
  };
}

export function fieldsOf(form: RoleForm): RoleFields {
  const { description, instructions, program, model, advisor, effort } = form;
  return {
    ...{ description, instructions, program, model, advisor, effort },
    owns: items(form.owns),
    ...readTools(form.tools),
  };
}

/** `spec-writer` as "spec writer". */
export const roleTitle = (name: string) => name.replace(/[-_]+/g, " ");

/** A model's family for a card: "Opus" for `opus` and `claude-opus-5-5`; another one's name. */
export function modelFamily(model: string): string {
  const claude = /^(?:claude-)?(fable|opus|sonnet|haiku)(?=$|-)/.exec(model);
  if (claude === null) return modelName(undefined, model);
  return claude[1][0].toUpperCase() + claude[1].slice(1);
}

export interface Setup {
  program: string;
  model: string;
}

/** What Agent and model offers: nothing set, each program with its own default, and each of its
 *  models; and what the role has, when none of them is it. */
export function setups(state: LiveState | null, now: Setup): [Setup, string][] {
  const found: [Setup, string][] = [[{ program: "", model: "" }, "Folder's default"]];
  for (const provider of state?.providers ?? []) {
    const label = provider.label ?? provider.name;
    found.push([{ program: provider.name, model: "" }, label]);
    for (const { value } of provider.models) {
      found.push([
        { program: provider.name, model: value },
        `${label} · ${modelName(provider, value)}`,
      ]);
    }
  }
  if (!found.some(([each]) => each.program === now.program && each.model === now.model)) {
    const provider = providerOf(state, now.program);
    const label = [provider?.label ?? now.program, now.model && modelName(provider, now.model)];
    found.push([now, label.filter(Boolean).join(" · ")]);
  }
  return found;
}

export const providerOf = (state: LiveState | null, program: string): ProviderView | undefined =>
  state?.providers.find((provider) => provider.name === program);

/** The form with another program and model, less what that program does not take. */
export function withSetup(state: LiveState | null, form: RoleForm, setup: Setup): RoleForm {
  const efforts = providerOf(state, setup.program)?.efforts;
  return {
    ...form,
    ...setup,
    advisor: setup.program === "" || setup.program === ADVISED ? form.advisor : "",
    effort: efforts === undefined || efforts.includes(form.effort) ? form.effort : "",
  };
}

/** The form's field an error of a save is about (`owns: …`), and what it says. */
export function mistake(said: string): { field: keyof RoleForm | null; message: string } {
  const [, key, message] = /^([a-z]+): (.*)$/s.exec(said) ?? [];
  const field = { program: "model", skills: "tools" }[key] ?? key;
  if (field === undefined || !(field in BLANK)) return { field: null, message: said };
  return { field: field as keyof RoleForm, message };
}

/** What an agent of a workflow runs with: what its step says, else the workflow's own setting for
 *  its role, else the role's; "" for what none of them says. */
export function setupOf(
  data: Record<string, unknown>,
  roles: readonly RoleRow[],
  agent: Record<string, unknown>,
): Setup {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const name = text(agent.role);
  const row = roles.find((role) => role.name === name);
  const inFile = (data.roles as Record<string, { model?: unknown } | null> | undefined)?.[name];
  const own = text(agent.program);
  // Another program than the role's does not have its model.
  const same = own === "" || own === (row?.program || ADVISED);
  const model = text(agent.model) || (same ? text(inFile?.model) || (row?.model ?? "") : "");
  const program = own || (row?.program ?? "");
  // A workflow's own models are Claude's.
  return { program: program || (model === "" ? "" : ADVISED), model };
}

/** Its model in a word or two, or its program when it only says that; "" for neither. */
export function modelText(
  state: LiveState | null,
  data: Record<string, unknown>,
  roles: readonly RoleRow[],
  agent: Record<string, unknown>,
): string {
  const { program, model } = setupOf(data, roles, agent);
  const provider = providerOf(state, program);
  return model === "" ? (program && (provider?.label ?? program)) : modelName(provider, model);
}
