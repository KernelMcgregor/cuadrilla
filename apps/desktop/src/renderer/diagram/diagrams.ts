// A chat's diagrams and the views of the project's map, as agentd lists them (`_view` in
// services/agentd/src/agentd/core/diagram_views.py), and what is said beside a drawing: its parts and
// links that are new or change. What an agent wrote in one is text, to be shown as text.

import type { DiagramRef } from "../../main/diagrams";
import { and } from "../skills/inventory";

export type Change = "added" | "modified" | "removed" | "unchanged";

export interface DiagramPart {
  id: string;
  /** What it is: frontend, backend, database, external…; null or missing: not said. */
  kind?: string | null;
  label: string;
  sublabel: string | null;
  detail: string | null;
  change: Change | null;
  /** The frame it is in: a repository or a service. */
  group: string | null;
  /** In the project's map: its file, from the project's folder, and the chats that changed it last. */
  source?: string | null;
  chats?: PartChat[];
  /** How many lines of its files the chat changed; null or missing: not known, or an older agentd. */
  lines?: number | null;
}

export interface PartChat {
  id: string;
  title: string;
  state: string;
  merged: boolean;
}

export interface DiagramLink {
  from: string;
  to: string;
  /** The ids of the two parts; the names above are their labels. */
  from_id?: string;
  to_id?: string;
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

/** A repository of the project, as the map has it. */
export interface MapRepo {
  /** "" for a project's only one. */
  name: string;
  branch: string;
  /** The commit it was read at; null: it isn't in the map. */
  commit: string | null;
  /** How many commits its branch has since; null: not known. */
  behind: number | null;
}

/** The project's map (`map_view` in services/agentd/src/agentd/core/project_map.py). */
export interface ProjectMap {
  diagrams: Diagram[];
  repos: MapRepo[];
  /** Whether cuadrilla drew it, so that how old it is is known. */
  known: boolean;
  stale: boolean;
  /** The chat that draws it, and whether it does now. */
  chat: string | null;
  drawing: boolean;
  /** Why it can't be drawn; null: it can. */
  problem: string | null;
}

/** The view of the parts comes first, then the others by name. */
const FIRST = "architecture";

export function asMap(raw: unknown): ProjectMap {
  const map = (raw ?? {}) as Partial<ProjectMap>;
  const rank = ({ name }: Diagram) => (name === FIRST ? 0 : 1);
  return {
    diagrams: [...asDiagrams(raw)].sort((a, b) => rank(a) - rank(b)),
    repos: map.repos ?? [],
    known: map.known === true,
    stale: map.stale === true,
    chat: map.chat ?? null,
    drawing: map.drawing === true,
    problem: map.problem ?? null,
  };
}

const commits = (count: number) => `${count} commit${count === 1 ? "" : "s"}`;

/** How far a stale map is behind: "2 commits behind develop". */
export function behindOf(repos: readonly MapRepo[]): string {
  const missing = repos.filter(({ commit }) => commit === null);
  if (missing.length > 0) {
    return `${missing.map(({ name }) => name).join(" and ")} ${missing.length === 1 ? "isn’t" : "aren’t"} in it yet`;
  }
  if (repos.some(({ behind }) => behind === null)) return "The code has moved on since it was drawn";
  const moved = repos.filter(({ behind }) => behind! > 0);
  const total = moved.reduce((sum, { behind }) => sum + behind!, 0);
  const branches = new Set(moved.map(({ branch }) => branch));
  return `${commits(total)} behind${branches.size === 1 ? ` ${[...branches][0]}` : ""}`;
}

/** What the map was read at: "develop 7a1c2e0", with the repository's name where there are several. */
export const readAt = (repos: readonly MapRepo[]): { name: string; branch: string; commit: string }[] =>
  repos.flatMap(({ name, branch, commit }) => (commit === null ? [] : [{ name, branch, commit: commit.slice(0, 7) }]));

/** The repositories' colours, on the light and the dark theme, in the order the view has them. */
const TONES = [
  ["#7c3aed", "#b79cfb"],
  ["#0f766e", "#2dd4bf"],
  ["#c2410c", "#fb923c"],
  ["#1d5bdc", "#7db0fb"],
  ["#be185d", "#f472b6"],
  ["#4d7c0f", "#a3e635"],
] as const;

export type Tone = readonly [light: string, dark: string];

export function tonesOf({ parts }: Diagram, repos: readonly MapRepo[]): ReadonlyMap<string, Tone> {
  const named = new Set(repos.map(({ name }) => name));
  const seen = parts.flatMap(({ group }) => (group !== null && named.has(group) ? [group] : []));
  return new Map([...new Set([...seen, ...named])].map((name, at) => [name, TONES[at % TONES.length]]));
}

export interface Neighbour {
  key: string;
  /** Its repository, where that is another one. */
  group: string | null;
  text: string;
}

/** What calls the part, and what it calls. */
export function neighboursOf({ links }: Diagram, part: DiagramPart): { callers: Neighbour[]; calls: Neighbour[] } {
  const line = (key: number, group: string | null, name: string, label: string | null): Neighbour => ({
    key: String(key),
    group: group === part.group ? null : group,
    text: [name, label].filter(Boolean).join(" · "),
  });
  return {
    callers: links.flatMap((link, at) =>
      link.to_id === part.id ? [line(at, link.from_group, link.from, link.label)] : [],
    ),
    calls: links.flatMap((link, at) =>
      link.from_id === part.id ? [line(at, link.to_group, link.to, link.label)] : [],
    ),
  };
}

/** What a page says is picked: a part's id, null for none; undefined: it says something else. */
export function partPicked(data: unknown): string | null | undefined {
  const { diagramPart } = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  return typeof diagramPart === "string" || diagramPart === null ? diagramPart : undefined;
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
