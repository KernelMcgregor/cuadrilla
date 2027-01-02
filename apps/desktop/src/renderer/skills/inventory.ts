// What shapes the agents of the window's folder, as agentd's `/api/inventory` lists it
// (services/agentd/src/agentd/core/inventory.py), in the words the Skills and tools page uses.

import { useCallback, useEffect, useRef, useState } from "react";

import { problem } from "../chats/api";
import { titled } from "../workflows/library";
import type { Origin } from "../workflows/workflows";

export interface From {
  kind: "repo" | "user" | "plugin" | "app";
  /** The repository's folder. */
  repo?: string;
  /** `name@marketplace`. */
  plugin?: string;
}

/** A row that comes from a file. */
export interface Placed {
  source: From;
  /** From the folder, or with ~; null for a server added in the app. */
  file: string | null;
  path: string | null;
  /** The ids of those that read it. */
  harnesses: string[];
}

export interface SkillRow extends Placed {
  name: string;
  description: string;
  file: string;
  path: string;
  /** Every file that leads to it. */
  files: string[];
  /** A role can name it: the service can hand it to an agent. */
  routable: boolean;
  /** It is the project's own: Edit writes its file. Any other is only read. */
  editable: boolean;
}

/** A skill's file as the service reads it, to show and to edit. */
export interface SkillText {
  name: string;
  description: string;
  text: string;
  /** Of the file, so that a save writes over nothing you have not seen. */
  version: string;
  /** It holds a token, which `text` leaves out: it can't be edited here. */
  locked: boolean;
}

export interface HookRow extends Placed {
  event: string;
  matcher: string | null;
  type: string;
  runs: string;
  on: boolean;
}

export interface ServerRow extends Placed {
  name: string;
  transport: string;
  /** Its command, or its URL's host. */
  target: string;
  env: string[];
  headers: string[];
  /** null: its configuration doesn't name them. */
  tools: string[] | null;
  on: boolean;
}

export interface ToolRow {
  harness: string;
  name: string;
  description: string;
}

export interface RoleEntry {
  name: string;
  origin: Origin;
  file: string | null;
  description: string;
  tools: string[];
  skills: string[];
  /** The workflows it runs in. */
  used_by: string[];
}

export interface Harness {
  id: string;
  label: string;
}

export type Warning =
  | { kind: "same_name"; name: string; files: string[] }
  | { kind: "one_harness"; name: string; files: string[]; missing: string[] }
  /** It says otherwise than the project's automation profile: both values of the dial. */
  | { kind: "profile"; name: string; files: string[]; dial: string; value: string; profile: string }
  /** It would have a connection (null: whatever is production) used without asking, to no effect. */
  | { kind: "connection"; name: string; files: string[]; connection: string | null; line: string };

export interface Problem {
  file: string | null;
  reason: string;
}

export interface Inventory {
  harnesses: Harness[];
  skills: SkillRow[];
  instructions: Placed[];
  hooks: HookRow[];
  mcp_servers: ServerRow[];
  tools: ToolRow[];
  roles: RoleEntry[];
  warnings: Warning[];
  problems: Problem[];
}

const LISTS = [
  ...(["harnesses", "skills", "instructions", "hooks", "mcp_servers"] as const),
  ...(["tools", "roles", "warnings", "problems"] as const),
];

/** The listing from a reply, or null for anything else. */
export function asInventory(raw: unknown): Inventory | null {
  if (typeof raw !== "object" || raw === null) return null;
  const body = raw as Record<string, unknown>;
  return LISTS.every((list) => Array.isArray(body[list])) ? (raw as Inventory) : null;
}

/** The listing of the folder; read again when the service starts and when you come back to the
 *  window, as the files change outside it too. */
export function useInventory(project: string, starts: number) {
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const read = useCallback(async () => {
    if (project === "") return;
    const ticket = ++latest.current;
    try {
      const path = `/api/inventory?${new URLSearchParams({ project })}`;
      const next = asInventory(await window.openfleet.agentd.call("GET", path));
      if (ticket !== latest.current) return;
      if (next === null) throw new Error("The service sent no list of skills and tools");
      setInventory(next);
      setError(null);
    } catch (failure) {
      if (ticket === latest.current) setError(problem(failure));
    }
  }, [project]);
  useEffect(() => {
    void read();
    const again = () => void read();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [read, starts]);
  return { inventory, error, read };
}

export const and = (names: string[]) => new Intl.ListFormat("en-GB").format(names);

/** A harness's name in a badge: "Gemini" for Gemini CLI, "Copilot" for GitHub Copilot. */
export function harnessName(harnesses: readonly Harness[], id: string): string {
  const label = harnesses.find((each) => each.id === id)?.label ?? id;
  return label.replace(/ CLI$/, "").replace(/^GitHub /, "");
}

const pluginName = ({ plugin = "" }: From) => plugin.split("@")[0];

/** Claude Code's copy of a skill of claude.ai, in a folder of its own. */
const isSynced = ({ source, file }: Placed) =>
  source.kind === "user" && /\/skills\/synced\//.test(file ?? "");

/** The heading a row is under. */
export function groupOf(row: Placed): string {
  const { source, file } = row;
  switch (source.kind) {
    case "repo":
      // In a folder of several repositories, a file in one of them starts with its name.
      return source.repo && file?.startsWith(`${source.repo}/`) ? source.repo : "This repo";
    case "user":
      return isSynced(row) ? "Synced from Claude" : "You";
    case "plugin":
      return `Plugin: ${pluginName(source)}`;
    case "app":
      return "Added in the app";
  }
}

/** As listed, but with what claude.ai put among yours after it. The service lists the repo's rows,
 *  then yours, then the plugins'. */
export const syncedLast = <Row extends Placed>(rows: readonly Row[]): Row[] => {
  const place = (row: Row) => (isSynced(row) ? 1 : ["plugin", "app"].includes(row.source.kind) ? 2 : 0);
  return [...rows].sort((one, other) => place(one) - place(other));
};

/** `rows` by `group`, in the order each is first seen. */
export function grouped<Row>(rows: readonly Row[], group: (row: Row) => string): [string, Row[]][] {
  const found = new Map<string, Row[]>();
  for (const row of rows) {
    const name = group(row);
    found.set(name, [...(found.get(name) ?? []), row]);
  }
  return [...found];
}

/** A skill's folder. */
export const folderOf = (file: string) => file.replace(/\/SKILL\.md$/, "");

/** Where a row is, beside its name: a plugin's own name, where a capability's is turned on, else its
 *  folder. */
export const placeOf = (skill: SkillRow) =>
  skill.source.kind === "plugin"
    ? pluginName(skill.source)
    : skill.source.kind === "app"
      ? "Settings › Capabilities"
      : folderOf(skill.file);

/** What a skill sets on a dial of the automation profile, and what the profile says there. */
const SKILL_DOES: Record<string, Record<string, string>> = {
  permissions: {
    edit: "Asks before it runs commands",
    safe_commands: "Runs commands without asking",
    all_but_denied: "Runs any command without asking",
  },
  commit: { you: "Leaves the commits to you", step: "Commits by itself" },
  push: { pr: "Holds back pushes", commit: "Pushes every commit" },
  pull_request: {
    you: "Leaves the pull request to you",
    draft: "Opens a pull request",
    ready: "Opens a pull request",
  },
  merge: { never: "Never merges", listed: "Merges by itself" },
};
const PROFILE_SAYS: Record<string, Record<string, string>> = {
  permissions: {
    edit: "agents only read and edit",
    safe_commands: "agents run safe commands",
    all_but_denied: "agents run everything but the deny list",
  },
  commit: { you: "you commit", step: "agents commit each step" },
  push: { pr: "agents push when the PR opens", commit: "agents push every commit" },
  pull_request: {
    you: "you open PRs",
    draft: "PRs open as drafts",
    ready: "PRs open when checks pass",
  },
  merge: { never: "agents never merge", listed: "agents merge into listed branches" },
};

/** What to know of a skill before you count on it. */
export function warningsOf(skill: SkillRow, inventory: Inventory): string[] {
  const said: string[] = [];
  for (const warning of inventory.warnings) {
    if (!warning.files.includes(skill.file) || warning.name !== skill.name) continue;
    if (warning.kind === "same_name") {
      const others = inventory.skills.filter(
        (each) => each !== skill && each.name === skill.name && warning.files.includes(each.file),
      );
      const text = sameName(skill, others);
      if (text !== null) said.push(text);
    } else if (warning.kind === "profile") {
      const does = SKILL_DOES[warning.dial]?.[warning.value];
      const yours = PROFILE_SAYS[warning.dial]?.[warning.profile];
      if (does && yours) said.push(`${does}; your profile says ${yours}`);
    } else if (warning.kind === "connection") {
      const which = warning.connection ?? "production";
      said.push(`Wants changes to ${which} made without asking; what you set for it still holds`);
    } else if (warning.kind === "one_harness" && skill.source.kind === "repo") {
      // One of yours is for the programs you use: its badges say which. The repo's is the team's.
      const missing = warning.missing.map((id) => harnessName(inventory.harnesses, id));
      const where = folderOf(skill.file).replace(/\/[^/]*$/, "");
      said.push(`Only in ${where}: ${and(missing)} won't see it`);
    }
  }
  return said;
}

const byClaude = (skill: SkillRow) => skill.harnesses.includes("claude");

/** Which other skill has its name. Claude Code takes yours over the repo's, so the one of yours
 *  says so for both. */
function sameName(skill: SkillRow, others: readonly SkillRow[]): string | null {
  const repos = others.filter((each) => each.source.kind === "repo");
  if (skill.source.kind === "user" && repos.length > 0) {
    const uses = byClaude(skill) && repos.some(byClaude) ? "; Claude Code uses this one" : "";
    return `Same name as the repo's ${skill.name} skill${uses}`;
  }
  const rest = skill.source.kind === "repo" ? others.filter((each) => each.source.kind !== "user") : others;
  if (rest.length === 0) return null;
  return `Same name as the skill in ${and(rest.map((each) => folderOf(each.file)))}`;
}

/** What each harness calls the moment, less its capitals. */
const EVENTS: Record<string, string> = {
  pretooluse: "Before a tool runs",
  beforetool: "Before a tool runs",
  posttooluse: "After a tool runs",
  aftertool: "After a tool runs",
  posttoolusefailure: "After a tool fails",
  permissionrequest: "When it asks for permission",
  userpromptsubmit: "When you send a message",
  beforesubmitprompt: "When you send a message",
  beforeagent: "Before the agent answers",
  afteragent: "After the agent answers",
  stop: "When the agent stops",
  subagentstart: "When a sub-agent starts",
  subagentstop: "When a sub-agent stops",
  sessionstart: "When a session starts",
  sessionend: "When a session ends",
  notification: "When it notifies you",
  precompact: "Before the conversation is shortened",
  precompress: "Before the conversation is shortened",
  postcompact: "After the conversation is shortened",
  beforeshellexecution: "Before a command runs",
  aftershellexecution: "After a command runs",
  beforemcpexecution: "Before an MCP tool runs",
  aftermcpexecution: "After an MCP tool runs",
  beforereadfile: "Before a file is read",
  afterfileedit: "After a file is edited",
};

/** When a hook runs, in words. */
export const eventName = (event: string) =>
  EVENTS[event.toLowerCase()] ??
  titled(event.replace(/(?<=[a-z])(?=[A-Z])/g, " ").toLowerCase());

/** What an MCP server lets an agent do, in words. */
export function serverSays({ transport, target, tools, env, headers }: ServerRow): string {
  const reach = transport === "stdio" ? `Runs ${target}` : `Connects to ${target}`;
  const gives =
    tools === null
      ? "agents can use every tool it offers"
      : tools.length === 0
        ? "agents can use none of its tools"
        : `agents can use ${and(tools)}`;
  const needs = [...env, ...headers];
  return `${reach}; ${gives}${needs.length > 0 ? `. It is given ${and(needs)}` : ""}`;
}

export const holds = (needle: string, ...texts: (string | null | undefined)[]) =>
  needle === "" || texts.some((text) => text?.toLowerCase().includes(needle));

/** The one search of skills, for the page and for a role's. `needle` in lower case. */
export const skillMatches = (skill: SkillRow, needle: string) =>
  holds(needle, skill.name, skill.description, skill.file);
