// The Usage view's data: what a period was spent on (`/api/usage`, core/usage.py in
// services/agentd), agentd's cost report by model (`/api/cost`, core/costs.py), and the periods,
// bars and words the view draws from them.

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

/** Whether no chat has a turn yet, a deleted one included: the ledger lists those that do. */
export const nothingSpent = ({ total, tasks }: Ledger): boolean =>
  tasks.length === 0 && total.turns === 0;

/** The report by model, of all the recorded spend. */
export const COST_PATH = "/api/cost?by=model";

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

/** Turns summed: `cost_usd` null when none reported a cost. */
export interface Spend {
  turns: number;
  /** Turns without a reported cost (Codex). */
  unpriced: number;
  tokens: number;
  cost_usd: number | null;
}

export interface UsedChat extends Spend {
  id: string;
  title: string;
  project: string | null;
  /** Null for what is no chat, such as the orchestrator. */
  workflow: string | null;
  agents: number;
  merged: boolean;
}

export interface UsedWorkflow extends Spend {
  name: string;
  chats: number;
  merged: number;
  /** The average cost of a chat merged with it. */
  per_merge_usd: number | null;
}

export interface Budget {
  /** Null: every project's. */
  project: string | null;
  amount_usd: number;
  period: "day" | "month" | "total";
  /** Percent of the amount. */
  warn_at: number;
  hard_stop: boolean;
  spent_usd: number;
  percent: number | null;
}

export interface Usage {
  since: string;
  until: string;
  total: Spend;
  agents: number;
  seconds: number;
  days: string[];
  /** By day, then by program. */
  series: Record<string, Record<string, Spend>>;
  /** The most tokens first. */
  programs: string[];
  /** The costliest first. */
  chats: UsedChat[];
  merged: number;
  workflows: UsedWorkflow[];
  cheapest: UsedWorkflow | null;
  budgets: Budget[];
}

export const usagePath = (since: string) => `/api/usage?since=${since}`;

/** As far back as the service counts days (costs.MAX_RANGE_DAYS), less one for time zones. */
export function allTime(today = new Date()): string {
  return day(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 3650));
}

/** The period from agentd's reply, or null for anything without a total and chats. */
export function asUsage(raw: unknown): Usage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const body = raw as Partial<Usage>;
  if (typeof body.total !== "object" || body.total === null || !Array.isArray(body.chats)) return null;
  return {
    ...(body as Usage),
    days: body.days ?? [],
    series: body.series ?? {},
    programs: body.programs ?? [],
    workflows: body.workflows ?? [],
    cheapest: body.cheapest ?? null,
    budgets: body.budgets ?? [],
  };
}

export interface Bar {
  day: string;
  /** Each program's part, in the order of `programs`. */
  values: number[];
  total: number;
}

/** The bars of the days given: in dollars when every turn reported its cost; else in tokens, which
 *  every program reports, so that a program without costs still shows. */
export function bars(usage: Usage, days: readonly string[]): { unit: "usd" | "tokens"; bars: Bar[] } {
  const unit = usage.total.unpriced === 0 ? "usd" : "tokens";
  return {
    unit,
    bars: days.map((each) => {
      const spent = usage.series[each] ?? {};
      const values = usage.programs.map((program) =>
        unit === "usd" ? (spent[program]?.cost_usd ?? 0) : (spent[program]?.tokens ?? 0),
      );
      return { day: each, values, total: values.reduce((sum, value) => sum + value, 0) };
    }),
  };
}

/** The programs none of whose turns reported a cost: the money leaves them out. */
export function costless(usage: Usage): string[] {
  return usage.programs.filter((program) =>
    Object.values(usage.series).every((cells) => (cells[program]?.cost_usd ?? null) === null),
  );
}

/** `11 h 20 m`, or `45 m`. */
export function timeWords(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours === 0 ? `${minutes} m` : `${hours} h ${minutes % 60} m`;
}

/** A cell of a CSV file. One a spreadsheet would run as a formula is text: a chat's title is
 *  whatever was typed. */
function cell(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The period's chats as a CSV file. */
export function toCsv(usage: Usage): string {
  const rows: (string | number | null)[][] = [
    ["Chat", "Project", "Workflow", "Agents", "Turns", "Tokens", "Cost (USD)", "Merged"],
    ...usage.chats.map((chat) => [
      chat.title,
      chat.project,
      chat.workflow,
      chat.agents,
      chat.turns,
      chat.tokens,
      chat.cost_usd === null ? null : Number(chat.cost_usd.toFixed(4)),
      chat.merged ? "yes" : "no",
    ]),
  ];
  return rows.map((row) => `${row.map(cell).join(",")}\r\n`).join("");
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
