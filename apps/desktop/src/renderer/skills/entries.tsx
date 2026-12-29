// The rows of each kind on the Skills and tools page, and what each one's details say, from the
// service's listing (inventory.ts).

import type { ReactNode } from "react";

import { Markdown } from "../design/Markdown";
import { SOURCE_LABEL } from "../workflows/library";
import { roleTitle } from "../workflows/roles";
import {
  and,
  eventName,
  grouped,
  groupOf,
  harnessName,
  holds,
  serverSays,
  skillMatches,
  syncedLast,
  warningsOf,
  type Inventory,
  type Placed,
  type SkillRow,
} from "./inventory";

export type Kind = "skills" | "instructions" | "tools" | "mcp_servers" | "hooks" | "roles";

export interface Entry {
  key: string;
  name: string;
  /** One line in the list, whole in the details. */
  about: ReactNode;
  /** Where it comes from, in a word or two. */
  source: string;
  /** Its file, from the folder or with ~, and the whole path of it. */
  file: string | null;
  path: string | null;
  warnings: string[];
  /** The harnesses that read it, by id. */
  readers: string[];
  off: boolean;
  /** It is the repo's own. */
  own: boolean;
  /** What its details list. */
  facts: [name: string, says: ReactNode][];
  /** The facts say all that `about` does. */
  told?: boolean;
  /** What a search looks through; a skill has its own. */
  words: (string | null)[];
  /** A skill has a page of its own, with its text. */
  skill?: SkillRow;
  /** A role's name, to open it by. */
  role?: string;
}

const placed = (row: Placed) => ({
  ...{ file: row.file, path: row.path, readers: row.harnesses },
  ...{ source: groupOf(row), own: row.source.kind === "repo" },
});
const BARE = {
  ...{ file: null, path: null, warnings: [], readers: [], off: false, own: false, facts: [], words: [] },
};
/** A fact with nothing to say is left out. */
const list = (name: string, items: string[]): Entry["facts"] =>
  items.length > 0 ? [[name, and(items)]] : [];

/** The kind's entries that have `needle` (in lower case), under their headings. */
export function groupsOf(kind: Kind, inventory: Inventory, needle: string): [string, Entry[]][] {
  const found = entriesOf(kind, inventory).filter(({ skill, words }) =>
    skill ? skillMatches(skill, needle) : holds(needle, ...words),
  );
  return grouped(found, ({ source }) => source);
}

export function entriesOf(kind: Kind, inventory: Inventory): Entry[] {
  const named = (id: string) => harnessName(inventory.harnesses, id);
  switch (kind) {
    case "skills":
      return syncedLast(inventory.skills).map((skill) => ({
        ...{ ...BARE, ...placed(skill), key: skill.path, name: skill.name, skill },
        about: <Markdown text={skill.description} inline links={false} />,
        warnings: warningsOf(skill, inventory),
      }));
    case "instructions":
      return inventory.instructions.map((row) => ({
        ...{ ...BARE, ...placed(row), key: row.path ?? "", words: [row.file] },
        name: (row.file ?? "").replace(/^.*\//, ""),
        about:
          row.harnesses.length > 0
            ? `Read by ${and(row.harnesses.map(named))}`
            : "No agent program reads it here",
      }));
    case "tools":
      return inventory.tools.map(({ harness, name, description }) => ({
        ...{ ...BARE, key: `${harness}:${name}`, name, about: description, source: named(harness) },
        words: [name, description],
      }));
    case "mcp_servers":
      return inventory.mcp_servers.map((server, n) => ({
        ...{ ...BARE, ...placed(server), key: `${server.path}:${server.name}:${n}` },
        ...{ name: server.name, about: serverSays(server), told: true, off: !server.on },
        words: [server.name, server.file, serverSays(server)],
        facts: [
          [server.transport === "stdio" ? "Runs" : "Connects to", <code>{server.target}</code>],
          [
            "Tools",
            server.tools === null
              ? "Every tool it offers"
              : server.tools.length === 0
                ? "None"
                : and(server.tools),
          ],
          ...list("Is given", [...server.env, ...server.headers]),
        ],
      }));
    case "hooks":
      return inventory.hooks.map((hook, n) => {
        const every = hook.matcher === null || hook.matcher === "*";
        const runs = hook.type === "prompt" ? hook.runs : <code>{hook.runs}</code>;
        return {
          ...{ ...BARE, ...placed(hook), key: `${hook.path}:${hook.event}:${n}` },
          name: every ? eventName(hook.event) : `${eventName(hook.event)}: ${hook.matcher}`,
          ...{ about: runs, told: true, off: !hook.on },
          words: [eventName(hook.event), hook.event, hook.matcher, hook.runs, hook.file],
          facts: [
            ["When", eventName(hook.event)],
            ...(every ? [] : ([["Only for", <code>{hook.matcher}</code>]] as Entry["facts"])),
            [hook.type === "prompt" ? "Asks" : "Runs", runs],
          ],
        };
      });
    case "roles":
      return inventory.roles.map(({ name, origin, file, description, tools, skills, used_by }) => ({
        ...{ ...BARE, key: name, name: roleTitle(name), file, role: name, own: origin === "repo" },
        words: [name, roleTitle(name), description],
        source: origin === "user" ? "You" : SOURCE_LABEL[origin],
        about: <Markdown text={description} inline links={false} />,
        facts: [
          ...list("Tools", tools),
          ...list("Skills", skills),
          ...list("Used by", used_by),
        ],
      }));
  }
}
