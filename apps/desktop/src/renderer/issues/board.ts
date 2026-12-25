// The Issues view's board (ADR 0015): your columns, each with the cards whose status is placed in
// it (the main process works out each issue's column, src/main/trackers.ts), and Unmapped for
// the statuses not placed yet. When a card's column changes between two reads, it is
// highlighted: it slides to its place, or only fades in with Reduce Motion on.

import type { TrackerKind } from "@openfleet/forge";

import type { TrackersState, TrackerSettings } from "../../main/trackers";
import type { IssuesLayout } from "../layout/model";
import { issueId, type IssueRow, SOURCE_NAMES } from "./issues";

export const LAYOUTS: readonly (readonly [IssuesLayout, string])[] = [
  ["list", "List"],
  ["board", "Board"],
];

export interface BoardColumn {
  /** Null: Unmapped. */
  name: string | null;
  cards: IssueRow[];
}

/** The columns in their order, with Unmapped first while a card is in it, or when `unmapped`
 *  asks for it (another lane has one). In a column, the cards keep the rows' order: the newest
 *  change first. */
export function columnsOf(
  rows: readonly IssueRow[],
  columns: readonly string[],
  unmapped = false,
): BoardColumn[] {
  const board: BoardColumn[] = columns.map((name) => ({ name, cards: [] }));
  const rest: BoardColumn = { name: null, cards: [] };
  for (const row of rows) {
    const column = board.find((each) => each.name === (row.issue.column ?? null)) ?? rest;
    column.cards.push(row);
  }
  return unmapped || rest.cards.length > 0 ? [rest, ...board] : board;
}

/** Whether a card has no column of the board. */
export const isUnmapped = ({ issue }: IssueRow, columns: readonly string[]): boolean =>
  !columns.includes(issue.column ?? "");

/** Where a card is: its status, and that status's column (null: Unmapped). */
export interface Place {
  local: boolean;
  status: string | null;
  column: string | null;
}

export const placesOf = (rows: readonly IssueRow[]): Map<string, Place> =>
  new Map(
    rows.map(({ issue }) => [
      issueId(issue),
      { local: issue.source === "local", status: issue.status, column: issue.column ?? null },
    ]),
  );

/** The cards whose status took them to another column. One that wasn't there before only came
 *  in, and one whose column was renamed, removed or given other statuses hasn't moved: a local
 *  issue's status is then a column the board no longer has. */
export function movedCards(
  before: ReadonlyMap<string, Place>,
  now: ReadonlyMap<string, Place>,
  columns: readonly string[],
): string[] {
  return [...now].flatMap(([id, place]) => {
    const was = before.get(id);
    if (was === undefined || was.column === place.column || was.status === place.status) return [];
    return was.local && !columns.includes(was.status ?? "") ? [] : [id];
  });
}

/** How a moved card is shown: sliding, or only fading in when the system asks for less motion. */
export type Highlight = "slide" | "fade";

export function highlightOf(
  match: ((query: string) => { matches: boolean }) | undefined,
): Highlight {
  try {
    return match?.("(prefers-reduced-motion: reduce)").matches ? "fade" : "slide";
  } catch {
    return "slide";
  }
}

/** How the board is grouped: in one lane, or in one per source or assignee. */
export type Grouping = "none" | "source" | "assignee";

export const GROUPINGS: readonly (readonly [Grouping, string])[] = [
  ["none", "none"],
  ["source", "source"],
  ["assignee", "assignee"],
];

export interface Lane {
  /** Null: the only one. */
  name: string | null;
  rows: IssueRow[];
}

/** The board's lanes, by name; those without an assignee come last. A card is in one lane only,
 *  its first assignee's. */
export function lanesOf(
  rows: readonly IssueRow[],
  grouping: Grouping,
  sourceOf: (row: IssueRow) => string,
): Lane[] {
  if (grouping === "none") return [{ name: null, rows: [...rows] }];
  const lanes = new Map<string, IssueRow[]>();
  const rest: IssueRow[] = [];
  for (const row of rows) {
    const name = grouping === "source" ? sourceOf(row) : row.issue.assignees[0];
    if (name === undefined) rest.push(row);
    else lanes.set(name, [...(lanes.get(name) ?? []), row]);
  }
  const named = [...lanes]
    .sort(([one], [other]) => one.localeCompare(other))
    .map(([name, own]) => ({ name, rows: own }));
  return rest.length > 0 ? [...named, { name: "No assignee", rows: rest }] : named;
}

/** What a column's name says about its work, for its dot; none for one that says nothing. */
export type ColumnTone = "ready" | "working" | "review" | "blocked";

const TONES: readonly (readonly [ColumnTone, RegExp])[] = [
  ["blocked", /block|wait|hold|stuck/i],
  ["review", /review|\bqa\b|test/i],
  ["working", /progress|doing|started|working/i],
  ["ready", /ready|to.?do|next|planned/i],
];

export const toneOf = (column: string): ColumnTone | undefined =>
  TONES.find(([, says]) => says.test(column))?.[0];

/** A source's statuses, as Columns and statuses places them. */
export interface StatusScope {
  source: TrackerKind;
  scope: string;
  statuses: string[];
}

/** The sources whose statuses are placed: a folder's GitHub repositories share theirs, and a
 *  local issue's statuses are the columns themselves. */
export function scopesOf(sources: TrackersState["sources"]): StatusScope[] {
  const scopes = new Map<string, StatusScope>();
  for (const { source, scope, statuses, unmapped } of sources) {
    if (source === "local") continue;
    const all = [...(scopes.get(scope)?.statuses ?? []), ...statuses, ...unmapped];
    scopes.set(scope, { source, scope, statuses: [...new Set(all)] });
  }
  return [...scopes.values()];
}

/** The column a status of the scope is in; null: Unmapped. */
export function placeOf(settings: TrackerSettings, scope: string, status: string): string | null {
  const map = settings.statusColumns[scope] ?? {};
  return Object.hasOwn(map, status) && settings.columns.includes(map[status]!)
    ? map[status]!
    : null;
}

/** `GitHub: Triage · Linear: Backlog`: what is placed in the column (null: in none). */
export const placedIn = (
  settings: TrackerSettings,
  scopes: readonly StatusScope[],
  column: string | null,
): string =>
  scopes
    .map(({ source, scope, statuses }) => ({
      name: SOURCE_NAMES[source],
      own: statuses.filter((status) => placeOf(settings, scope, status) === column),
    }))
    .filter(({ own }) => own.length > 0)
    .map(({ name, own }) => `${name}: ${own.join(", ")}`)
    .join(" · ");

/** The settings with the status in the column (null: Unmapped). */
export function withPlace(
  settings: TrackerSettings,
  scope: string,
  status: string,
  column: string | null,
): TrackerSettings {
  const { [status]: _, ...others } = settings.statusColumns[scope] ?? {};
  const map = column === null ? others : { ...others, [status]: column };
  return { ...settings, statusColumns: { ...settings.statusColumns, [scope]: map } };
}

/** Why a column can't have the name, or null. `was`: the name it has, if it is there. */
export function nameProblem(
  settings: TrackerSettings,
  name: string,
  was: string | null = null,
): string | null {
  const wanted = name.trim().toLowerCase();
  if (wanted === "") return "Every column needs a name.";
  const taken = settings.columns.some((each) => each !== was && each.toLowerCase() === wanted);
  return taken ? `There is already a column named ${name.trim()}.` : null;
}

/** The settings with the column renamed; its statuses go along. */
export function withRenamed(settings: TrackerSettings, was: string, now: string): TrackerSettings {
  const rename = (column: string) => (column === was ? now : column);
  const statusColumns = Object.fromEntries(
    Object.entries(settings.statusColumns).map(([scope, map]) => [
      scope,
      Object.fromEntries(Object.entries(map).map(([status, column]) => [status, rename(column)])),
    ]),
  );
  return { ...settings, columns: settings.columns.map(rename), statusColumns };
}

/** The settings without the column; its statuses are Unmapped. */
export function withoutColumn(settings: TrackerSettings, name: string): TrackerSettings {
  const statusColumns = Object.fromEntries(
    Object.entries(settings.statusColumns).map(([scope, map]) => [
      scope,
      Object.fromEntries(Object.entries(map).filter(([, column]) => column !== name)),
    ]),
  );
  return { ...settings, columns: settings.columns.filter((each) => each !== name), statusColumns };
}

/** The settings with the column one place to the left or the right. */
export function withShifted(settings: TrackerSettings, name: string, by: -1 | 1): TrackerSettings {
  const columns = [...settings.columns];
  const at = columns.indexOf(name);
  const to = at + by;
  if (at === -1 || to < 0 || to >= columns.length) return settings;
  [columns[at], columns[to]] = [columns[to]!, columns[at]!];
  return { ...settings, columns };
}
