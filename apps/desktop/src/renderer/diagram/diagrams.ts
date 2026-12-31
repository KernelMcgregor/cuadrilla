// A chat's diagrams and the views of the project's map, as agentd lists them (`_view` in
// services/agentd/src/agentd/core/diagram_views.py), and what is said beside a drawing: its parts and
// links that are new or change. What an agent wrote in one is text, to be shown as text.

import type { DiagramRef } from "../../main/diagrams";
import { and } from "../skills/inventory";

export type Change = "added" | "modified" | "removed" | "unchanged";

export interface DiagramPart {
  id: string;
  label: string;
  sublabel: string | null;
  detail: string | null;
  change: Change | null;
  /** The frame it is in: a repository or a service. */
  group: string | null;
  /** How many lines of its files the chat changed; null or missing: not known, or an older agentd. */
  lines?: number | null;
}

export interface DiagramLink {
  from: string;
  to: string;
  from_group: string | null;
  to_group: string | null;
  label: string | null;
  detail: string | null;
  change: Change | null;
}

export interface Diagram {
  name: string;
  title: string;
  /** Its description, relative to the chat's worktree or the project. */
  file: string;
  drawn_at: string | null;
  parts: DiagramPart[];
  links: DiagramLink[];
  /** What each repository was compared with, of what a chat changed; older agentd: none. */
  bases?: { /** Null: the only one. */ name: string | null; branch: string; commit: string }[];
}

export const chatDiagramsPath = (chatId: string) =>
  `/api/agents/${encodeURIComponent(chatId)}/diagrams`;

export const mapPath = (project: string) => `/api/projects/${encodeURIComponent(project)}/map`;

export function asDiagrams(raw: unknown): Diagram[] {
  const { diagrams } = (raw ?? {}) as { diagrams?: unknown };
  return Array.isArray(diagrams) ? (diagrams as Diagram[]) : [];
}

/** The frame's address. `drawn_at` makes it another once the diagram is drawn again. */
export function frameAddress(ref: DiagramRef, dark: boolean, drawnAt: string | null): string {
  const look = new URLSearchParams({ embed: "1", theme: dark ? "dark" : "light", at: drawnAt ?? "" });
  const path = [ref.kind, ref.owner, ref.name].map(encodeURIComponent).join("/");
  return `diagram://page/${path}?${look}`;
}

/** The two a chat is about, by the names the lead gives them, with what they are. */
const PLAN = "plan";
export const DELTA = "delta";

export interface Choice {
  name: string;
  text: string;
  /** Null: not drawn (yet). */
  diagram: Diagram | null;
}

/** What the tab offers: Plan and What changed, both while there is one of them, then the others. */
export function choicesOf(diagrams: readonly Diagram[]): Choice[] {
  const find = (name: string) => diagrams.find((each) => each.name === name) ?? null;
  const known: Choice[] = [
    { name: PLAN, text: "Plan", diagram: find(PLAN) },
    { name: DELTA, text: "What changed", diagram: find(DELTA) },
  ];
  return [
    ...(known.some(({ diagram }) => diagram !== null) ? known : []),
    ...diagrams
      .filter(({ name }) => name !== PLAN && name !== DELTA)
      .map((diagram) => ({ name: diagram.name, text: diagram.title, diagram })),
  ];
}

/** The one drawn last. */
export const newest = (diagrams: readonly Diagram[]): Diagram | null =>
  diagrams.reduce<Diagram | null>(
    (last, each) => (last === null || (each.drawn_at ?? "") > (last.drawn_at ?? "") ? each : last),
    null,
  );

/** "develop at 7a1c2e0"; of several repositories, whose commits differ, the branches alone: the bar
 *  has no room for more, and `basesOf` has them. Null where it isn't known. */
function comparedWith({ bases = [] }: Diagram): string | null {
  if (bases.length === 0) return null;
  if (bases.length === 1) return `${bases[0].branch} at ${bases[0].commit}`;
  return and([...new Set(bases.map(({ branch }) => branch))]);
}

/** "backend: develop at 7a1c2e0", a line for each of several repositories. */
export const basesOf = ({ bases = [] }: Diagram): string | undefined =>
  bases.length < 2
    ? undefined
    : bases.map(({ name, branch, commit }) => `${name}: ${branch} at ${commit}`).join("\n");

/** What the bar says of it. `base`: the branch the chat started from, where its repositories agree. */
export function aboutOf(diagram: Diagram, base: string | null): string {
  const { name, title } = diagram;
  if (name === PLAN) {
    return "The lead's plan, before any file changes. Approve it in the Plan tab, or ask for changes here.";
  }
  if (name === DELTA) {
    const from = comparedWith(diagram) ?? base;
    return `What the chat changed: the project before${from === null ? "" : ` (${from})`} and after (the chat's branch), compared.`;
  }
  return title;
}

/** The heading over what is new or changes. */
export const headingOf = ({ name }: Diagram): string => (name === PLAN ? "Planned" : "Changed");

export interface Entry {
  key: string;
  change: Exclude<Change, "unchanged">;
  label: string;
  about: string;
}

const linesSaid = (n: number) => `${n} ${n === 1 ? "line" : "lines"}`;

const ORDER = ["added", "modified", "removed"] as const;

/** The parts and the named links that are new, then those that change, then those that go. A link
 *  without a name says nothing the two parts it joins don't. */
export function entriesOf({ parts, links }: Diagram): Entry[] {
  return ORDER.flatMap((change) => [
    ...parts
      .filter((part) => part.change === change)
      .map((part) => ({
        key: `part:${part.id}`,
        change,
        label: part.label,
        about: [part.group, part.detail ?? part.sublabel, part.lines ? linesSaid(part.lines) : null].filter(Boolean).join(" · "),
      })),
    ...links.flatMap((link, at) =>
      link.change !== change || link.label === null
        ? []
        : [
            {
              key: `link:${at}`,
              change,
              label: link.label,
              about: [
                `${link.from_group ?? link.from} → ${link.to_group ?? link.to}`,
                link.detail,
              ]
                .filter(Boolean)
                .join(", "),
            },
          ],
    ),
  ]);
}

const WORDS: [Change, string][] = [
  ["added", "new"],
  ["modified", "changed"],
  ["removed", "removed"],
  ["unchanged", "unchanged"],
];

/** The legend: new, changed and unchanged where anything changes, and removed where something is. */
export function legendOf({ parts, links }: Diagram): [Change, string][] {
  const changes = new Set([...parts, ...links].map((each) => each.change));
  if (!ORDER.some((change) => changes.has(change))) return [];
  return WORDS.filter(([change]) => change !== "removed" || changes.has(change));
}

/** "2 repos · 9 parts · 11 links", of a view of the map. */
export function countsOf({ parts, links }: Diagram): string {
  // The map frames each repository (ADR 0035).
  const groups = new Set(parts.map((part) => part.group).filter(Boolean)).size;
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  return [groups > 0 && count(groups, "repo"), count(parts.length, "part"), count(links.length, "link")]
    .filter(Boolean)
    .join(" · ");
}

/** The address a page asks to open, when it is one the browser may: what the page says is checked. */
export function linkAsked(data: unknown): string | null {
  const { diagramLink } = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  if (typeof diagramLink !== "string") return null;
  try {
    const url = new URL(diagramLink);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}
