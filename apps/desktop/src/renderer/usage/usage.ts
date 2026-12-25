// The Usage view's data: agentd's cost report (`/api/cost`, `report()` in
// services/agentd/src/agentd/core/costs.py) of a period, grouped by model, with its spend per
// day; and the periods and series the view draws from it.

import type { Ledger, LedgerRow } from "../ledger/ledger";

export type Period = "week" | "month";

export interface Report {
  since: string | null;
  until: string | null;
  rows: LedgerRow[];
  total: LedgerRow;
  /** Every local day of the range, YYYY-MM-DD. */
  days: string[];
  /** The spend per day and row label, only the days and rows with records. */
  series: Record<string, Record<string, { cost_usd: number | null; turns: number }>>;
}

const day = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** The first local day of the period: the week's Monday as agentd counts it, or the month's
 *  first. */
export function periodStart(period: Period, weekStart: string, today = new Date()): string {
  if (period === "week") return weekStart;
  return day(new Date(today.getFullYear(), today.getMonth(), 1));
}

/** The seven days of the week that starts on the Monday given. */
export function weekDays(start: string): string[] {
  const [year, month, dayOf] = start.split("-").map(Number);
  return Array.from({ length: 7 }, (_, at) => day(new Date(year, month - 1, dayOf + at)));
}

/** Whether no turn has run yet, in any chat, a deleted one included. */
export const nothingSpent = ({ total, tasks }: Ledger): boolean =>
  total.turns === 0 && !total.cost_usd && !tasks.some((each) => each.removed);

/** The report's route: by model, from the day given, or of all the recorded spend. */
export const costPath = (since: string | null) =>
  since === null ? "/api/cost?by=model" : `/api/cost?by=model&since=${since}`;

/** The report from agentd's reply, or null for anything without rows and a total. */
export function asReport(raw: unknown): Report | null {
  const report = (raw as { report?: unknown } | null)?.report;
  if (typeof report !== "object" || report === null) return null;
  const body = report as Record<string, unknown>;
  if (!Array.isArray(body.rows) || typeof body.total !== "object" || body.total === null) {
    return null;
  }
  return {
    since: typeof body.since === "string" ? body.since : null,
    until: typeof body.until === "string" ? body.until : null,
    rows: body.rows as LedgerRow[],
    total: body.total as LedgerRow,
    days: Array.isArray(body.days) ? (body.days as string[]) : [],
    series:
      typeof body.series === "object" && body.series !== null
        ? (body.series as Report["series"])
        : {},
  };
}

/** How many series the chart colours; the rest are summed as Other. */
export const SERIES = 3;
export const OTHER = "Other";

export interface Stack {
  day: string;
  /** Each series' spend that day, in the order of `names`. */
  values: number[];
  total: number;
}

/** The chart's series: the models that cost most, in that order, then Other for the rest, any
 *  spend under another label included; and each day's spend in them. A colour follows its model,
 *  never its rank on a day. */
export function stacks(report: Report): { names: string[]; days: Stack[] } {
  const ranked = [...report.rows]
    .filter((row) => !row.removed)
    .sort((a, b) => (b.cost_usd ?? 0) - (a.cost_usd ?? 0))
    .map((row) => row.label);
  const named = ranked.slice(0, SERIES);
  const unnamed = Object.values(report.series).some((spent) =>
    Object.keys(spent).some((label) => !named.includes(label)),
  );
  const names = ranked.length > SERIES || unnamed ? [...named, OTHER] : named;
  const days = report.days.map((date) => {
    const spent = report.series[date] ?? {};
    const values = names.map(() => 0);
    for (const [label, { cost_usd }] of Object.entries(spent)) {
      const at = named.indexOf(label);
      const slot = at === -1 ? names.indexOf(OTHER) : at;
      if (slot !== -1) values[slot] += cost_usd ?? 0;
    }
    return { day: date, values, total: values.reduce((sum, value) => sum + value, 0) };
  });
  return { names, days };
}

/** A day as the chart's axis shows it: Mon 14. */
export function dayLabel(date: string): string {
  const [year, month, dayOf] = date.split("-").map(Number);
  const weekday = new Date(year, month - 1, dayOf).toLocaleDateString("en", { weekday: "short" });
  return `${weekday} ${dayOf}`;
}

/** A range as the header shows it: Dec 14 to 20, or Nov 30 to Dec 6. */
export function rangeLabel(first: string, last: string): string {
  const date = (text: string) => {
    const [year, month, dayOf] = text.split("-").map(Number);
    return new Date(year, month - 1, dayOf);
  };
  const [from, to] = [date(first), date(last)];
  const month = (value: Date) => value.toLocaleDateString("en", { month: "short" });
  const end =
    from.getMonth() === to.getMonth() ? `${to.getDate()}` : `${month(to)} ${to.getDate()}`;
  return `${month(from)} ${from.getDate()} to ${end}`;
}
