// The program, model and effort a chat runs on (ADR 0014): the folder's defaults, and what the
// New chat composer and the Folder settings offer. A program is an agentd provider; a chat's lead
// takes the folder's `default_provider` and its `lead` settings for that program (the service's
// `settings.resolve`), unless the composer names others.

import type { AgentView, LiveState, ProjectView, ProviderView } from "../tasks/state";

/** A model and an effort; "" for either: the one the settings give, or the program's own. */
export interface Setup {
  model: string;
  effort: string;
}

/** The tiers a folder's settings may set (the orchestrator's is global only). */
const FOLDER_TIERS = ["lead", "worker"] as const;

type Scope = Record<string, unknown>;

/** The programs a chat can run on: installed and signed in. One not checked yet counts, as it
 *  does for the service (`usable`); an older service that says nothing offers them all. */
export function offered(state: LiveState | null): ProviderView[] {
  return (state?.providers ?? []).filter((provider) => provider.usable !== false);
}

/** The program the folder's chats run on: its default while it can run, else the first that
 *  can, as the service falls back (`availability.choose`). "" when none is known. */
export function folderProgram(state: LiveState | null, project: ProjectView | undefined): string {
  const programs = offered(state).map((provider) => provider.name);
  const own = project?.default_provider;
  if (own !== undefined && programs.includes(own)) return own;
  return programs[0] ?? own ?? "";
}

/** A folder's own settings, or the global ones with `project` undefined. */
function scopeOf(state: LiveState | null, project?: string): Scope {
  const settings = state?.settings;
  const scope = project === undefined ? settings?.global : settings?.projects?.[project];
  return typeof scope === "object" && scope !== null ? scope : {};
}

function leadOf(scope: Scope, program: string): Setup {
  const tier = scope.lead as Record<string, Partial<Setup> | undefined> | undefined;
  const entry = typeof tier === "object" && tier !== null ? tier[program] : undefined;
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return { model: text(entry?.model), effort: text(entry?.effort) };
}

/** What the folder sets itself for its chats on `program`. */
export function folderOwn(state: LiveState | null, project: string, program: string): Setup {
  return leadOf(scopeOf(state, project), program);
}

/** What your settings give chats on `program` in a folder that sets nothing. */
export function yourSetup(state: LiveState | null, program: string): Setup {
  return leadOf(scopeOf(state), program);
}

/** What a chat on `program` gets with no choice of its own: the folder's value, else yours. */
export function folderDefaults(state: LiveState | null, project: string, program: string): Setup {
  const own = folderOwn(state, project, program);
  const yours = yourSetup(state, program);
  return { model: own.model || yours.model, effort: own.effort || yours.effort };
}

/** The folder's model and effort settings, for a request that replaces them. */
function tiersOf(state: LiveState | null, project: string): Scope {
  const scope = scopeOf(state, project);
  const data: Scope = {};
  for (const tier of FOLDER_TIERS) {
    if (typeof scope[tier] === "object" && scope[tier] !== null) data[tier] = { ...scope[tier] };
  }
  return data;
}

/** The body of `POST /api/settings` that sets the folder's chats on `program` to `setup` and
 *  keeps its other model and effort settings (the request replaces the folder's tiers). */
export function withFolderSetup(
  state: LiveState | null,
  project: string,
  program: string,
  setup: Setup,
): { project: string; data: Scope } {
  const data = tiersOf(state, project);
  const entry = Object.fromEntries(Object.entries(setup).filter(([, value]) => value !== ""));
  data.lead = { ...(data.lead as Scope | undefined), [program]: entry };
  return { project, data };
}

const number = (value: unknown) => (typeof value === "number" ? value : null);

/** A number the folder sets itself (such as `done_after_days`), or null when it takes yours. */
export const folderValue = (state: LiveState | null, project: string, key: string) =>
  number(scopeOf(state, project)[key]);

/** The same number in your settings, or null for the service's own. */
export const yourValue = (state: LiveState | null, key: string) => number(scopeOf(state)[key]);

/** The body of `POST /api/settings` that sets one number of the folder (null: takes yours) and
 *  keeps its tiers, which the request replaces; the service keeps what is not named. */
export function withFolderValue(
  state: LiveState | null,
  project: string,
  key: string,
  value: number | null,
): { project: string; data: Scope } {
  return { project, data: { ...tiersOf(state, project), [key]: value } };
}

/** A program's name as people know it. */
export const programLabel = (provider: ProviderView | undefined, name: string) =>
  provider?.label ?? name;

/** A model's name for a small space: its label, or for one named only by its id ("opus",
 *  "claude-opus-5-5", "gpt-5.2") that id as people write it ("Opus", "Opus 5.5", "GPT-5.2"). */
export function modelName(provider: ProviderView | undefined, value: string): string {
  const label = modelLabel(provider, value);
  if (label !== label.toLowerCase() || /[\s/]/.test(label)) return label;
  if (label.startsWith("gpt-")) return `GPT-${label.slice(4)}`;
  const claude = /^(?:claude-)?([a-z]+)(?:-(\d+)(?:-(\d{1,2}))?)?(?:-\d{8})?$/.exec(label);
  if (claude === null) return label;
  const [, family, major, minor] = claude;
  const version = [major, minor].filter(Boolean).join(".");
  return `${family[0].toUpperCase()}${family.slice(1)}${version && ` ${version}`}`;
}

/** A model's label, or its value for one the program does not list (yet). */
export function modelLabel(provider: ProviderView | undefined, value: string): string {
  return provider?.models.find((model) => model.value === value)?.label ?? value;
}

/** The program's models to pick from, by name: `own`, what your settings give, first, or Default
 *  when they give none. A name that stands for two (an alias and the version it means) shows once. */
export function modelsOffered(
  provider: ProviderView,
  own: string,
): { value: string; text: string }[] {
  const all = [own, ...provider.models.map((model) => model.value)].map((value) => ({
    value,
    text: value === "" ? "Default" : modelName(provider, value),
  }));
  return all.filter(({ text }, at) => all.findIndex((each) => each.text === text) === at);
}

/** The efforts to pick from: low, medium, high and the program's top one, of those it has. */
export function effortsOffered(provider: ProviderView | undefined): string[] {
  const has = provider?.efforts ?? [];
  const top = has.includes("max") ? "max" : "xhigh";
  return ["low", "medium", "high", top].filter((effort) => has.includes(effort));
}

/** An effort as people read it: `xhigh` as "Extra high". */
export const effortLabel = (effort: string): string =>
  effort === "xhigh" ? "Extra high" : `${effort.charAt(0).toUpperCase()}${effort.slice(1)}`;

/** What an agent runs on: "Claude Code · Opus 5.5"; only the model for one on the same
 *  program as `beside`. */
export function runsOn(state: LiveState | null, agent: AgentView, beside?: AgentView): string {
  const provider = state?.providers.find((each) => each.name === agent.provider);
  return [
    agent.provider === beside?.provider ? "" : programLabel(provider, agent.provider),
    agent.model === null ? "" : modelName(provider, agent.model),
  ]
    .filter(Boolean)
    .join(" · ");
}
