// The Issues view's board (ADR 0015): your columns, each with the cards whose status is placed in
// it (the main process works out each issue's column, src/main/trackers.ts), and Unmapped for
// the statuses not placed yet. When a card's column changes between two reads, it is
// highlighted: it slides to its place, or only fades in with Reduce Motion on.

import type { TrackerSettings } from "../../main/trackers";
import type { IssuesLayout } from "../layout/model";
import { issueId, type IssueRow } from "./issues";

export const LAYOUTS: readonly (readonly [IssuesLayout, string])[] = [
  ["list", "List"],
  ["board", "Board"],
];

export interface BoardColumn {
  /** Null: Unmapped. */
  name: string | null;
  cards: IssueRow[];
}

/** The columns in their order, with Unmapped first while a card is in it. In a column, the
 *  cards keep the rows' order: the newest change first. */
export function columnsOf(rows: readonly IssueRow[], columns: readonly string[]): BoardColumn[] {
  const board: BoardColumn[] = columns.map((name) => ({ name, cards: [] }));
  const unmapped: BoardColumn = { name: null, cards: [] };
  for (const row of rows) {
    const column = board.find((each) => each.name === (row.issue.column ?? null)) ?? unmapped;
    column.cards.push(row);
  }
  return unmapped.cards.length > 0 ? [unmapped, ...board] : board;
}

/** Where each card is: its column, null for Unmapped. */
export const placesOf = (rows: readonly IssueRow[]): Map<string, string | null> =>
  new Map(rows.map((row) => [issueId(row.issue), row.issue.column ?? null]));

/** The cards in another column than before. A card that wasn't there before only came in. */
export function movedCards(
  before: ReadonlyMap<string, string | null>,
  now: ReadonlyMap<string, string | null>,
): string[] {
  return [...now].flatMap(([id, column]) =>
    before.has(id) && before.get(id) !== column ? [id] : [],
  );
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

/** The statuses of one source as Columns and statuses shows them: the source's own and those
 *  only an issue still has, each with its column (null: Unmapped). */
export function statusRows(
  settings: TrackerSettings,
  scope: string,
  statuses: readonly string[],
): [status: string, column: string | null][] {
  const map = settings.statusColumns[scope] ?? {};
  return [...new Set(statuses)].map((status) => [
    status,
    Object.hasOwn(map, status) && settings.columns.includes(map[status]) ? map[status] : null,
  ]);
}

/** A column as Columns and statuses edits it: `id` stays through a rename, `was` is the name it
 *  had (null: a new column). */
export interface ColumnDraft {
  id: string;
  name: string;
  was: string | null;
}

/** Where the dialog placed each status, by scope: a column's draft id, or null for Unmapped. */
export type Placed = Record<string, Record<string, string | null>>;

export function draftsOf(columns: readonly string[]): ColumnDraft[] {
  return columns.map((name, index) => ({ id: `column-${index}`, name, was: name }));
}

/** Why the columns can't be saved, or null. */
export function columnsProblem(drafts: readonly ColumnDraft[]): string | null {
  const names = drafts.map((draft) => draft.name.trim());
  if (names.length === 0) return "The board needs a column.";
  if (names.some((name) => name === "")) return "Every column needs a name.";
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name.toLowerCase())) return `There are two columns named ${name}.`;
    seen.add(name.toLowerCase());
  }
  return null;
}

/** The settings with the columns as drafted and the statuses as placed. A status the dialog
 *  didn't show follows its column through a rename; a removed column's statuses are Unmapped. */
export function withColumns(
  settings: TrackerSettings,
  drafts: readonly ColumnDraft[],
  placed: Placed,
): TrackerSettings {
  const byWas = new Map(
    drafts.flatMap((draft) => (draft.was === null ? [] : [[draft.was, draft] as const])),
  );
  const byId = new Map(drafts.map((draft) => [draft.id, draft.name.trim()]));
  const scopes = new Set([...Object.keys(settings.statusColumns), ...Object.keys(placed)]);
  const statusColumns = Object.fromEntries(
    [...scopes].map((scope) => {
      const map = new Map<string, string>();
      for (const [status, column] of Object.entries(settings.statusColumns[scope] ?? {})) {
        const draft = byWas.get(column);
        if (draft !== undefined) map.set(status, draft.name.trim());
      }
      for (const [status, id] of Object.entries(placed[scope] ?? {})) {
        const column = id === null ? undefined : byId.get(id);
        if (column === undefined) map.delete(status);
        else map.set(status, column);
      }
      return [scope, Object.fromEntries(map)];
    }),
  );
  return { ...settings, columns: drafts.map((draft) => draft.name.trim()), statusColumns };
}

/** The columns renamed: a local issue in one goes along, since its status is its column. */
export function renamedColumns(drafts: readonly ColumnDraft[]): [was: string, now: string][] {
  return drafts.flatMap((draft) =>
    draft.was !== null && draft.was !== draft.name.trim() ? [[draft.was, draft.name.trim()]] : [],
  );
}
