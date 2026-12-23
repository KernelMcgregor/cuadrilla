// Overnight mode's data (docs/overnight.md): whether it is on and until when, and the morning
// summary not put away, as the live state carries it (`overnight` in /api/state) and
// `/api/overnight` answers; and the calls that turn it on, off, and put the summary away.

export interface SummaryItem {
  decision?: number;
  chat?: string;
  agent?: string;
  project?: string | null;
  kind?: string;
  title?: string;
  question?: string;
  answer?: string | null;
}

export interface MorningSummary {
  id: number;
  started_at: string;
  ended_at: string;
  summary: { finished: SummaryItem[]; decided: SummaryItem[]; waiting: SummaryItem[] };
}

export interface OvernightView {
  on: boolean;
  until: string | null;
  summary: MorningSummary | null;
}

const items = (value: unknown): SummaryItem[] =>
  Array.isArray(value) ? (value as SummaryItem[]) : [];

/** The view from what agentd sent; null from an older agentd, which has no overnight mode. */
export function asOvernight(raw: unknown): OvernightView | null {
  if (typeof raw !== "object" || raw === null) return null;
  const body = raw as Record<string, unknown>;
  if (typeof body.on !== "boolean") return null;
  const last = body.summary as Record<string, unknown> | null | undefined;
  const lists = (last?.summary ?? {}) as Record<string, unknown>;
  return {
    on: body.on,
    until: typeof body.until === "string" ? body.until : null,
    summary:
      last && typeof last.id === "number"
        ? {
            id: last.id,
            started_at: String(last.started_at ?? ""),
            ended_at: String(last.ended_at ?? ""),
            summary: {
              finished: items(lists.finished),
              decided: items(lists.decided),
              waiting: items(lists.waiting),
            },
          }
        : null,
  };
}

/** A stored time as the local time of day, `07:00`. */
export function timeOfDay(stamp: string): string {
  const moment = new Date(stamp);
  if (Number.isNaN(moment.getTime())) return stamp;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(moment.getHours())}:${pad(moment.getMinutes())}`;
}

/** What the top bar says: `Overnight until 07:00`, or `Overnight` when it is off. */
export function label(view: OvernightView | null): string {
  return view?.on && view.until ? `Overnight until ${timeOfDay(view.until)}` : "Overnight";
}

/** A time of day typed as `HH:MM`, or what is wrong. */
export function parseTime(text: string): string | { error: string } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
    return { error: "Enter a time such as 07:00." };
  }
  return `${match[1].padStart(2, "0")}:${match[2]}`;
}

export const DEFAULT_UNTIL = "07:00";

/** Turn it on until `until` (HH:MM, the next one), or off; the new view. */
export async function setOvernight(on: boolean, until?: string): Promise<OvernightView | null> {
  const body = on ? { on: true, until } : { on: false };
  return asOvernight(await window.openfleet.agentd.call("POST", "/api/overnight", body));
}

/** Put the morning summary away; the new view. */
export async function putAway(id: number): Promise<OvernightView | null> {
  return asOvernight(await window.openfleet.agentd.call("POST", "/api/overnight/seen", { id }));
}
