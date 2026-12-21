// The token ledger as the IDE reads it: the body of agentd's `/api/ledger` (`ledger()` in
// services/agentd/src/agentd/core/ledger.py, its rows from `report()` in core/costs.py), and
// the words of its figures.

export interface Tokens {
  in: number;
  out: number;
  cache_read: number;
  cache_write: number;
}

export interface LedgerRow {
  key: string | null;
  label: string;
  project: string | null;
  removed: boolean;
  /** null: not known (a removed agent's). */
  turns: number | null;
  /** Turns without a reported cost (Codex). */
  unpriced: number;
  tokens: Tokens;
  /** null: no turn of the row reported a cost. */
  cost_usd: number | null;
  /** Task rows only: how many agents the task holds. */
  agents?: number;
  /** Task rows only: the task's estimate in USD; null: none. */
  estimate_usd?: number | null;
}

export interface Week {
  /** The local Monday the week began, YYYY-MM-DD. */
  start: string;
  spent_usd: number;
  limit_usd: number | null;
  percent: number | null;
}

export interface Flag {
  kind: string;
  agent_id: string;
  project: string | null;
  text: string;
}

export interface Ledger {
  week: Week;
  tasks: LedgerRow[];
  agents: LedgerRow[];
  days: LedgerRow[];
  total: LedgerRow;
  flags: Flag[];
}

const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

/** The ledger from agentd's reply, or null for anything without a week and a total. */
export function asLedger(raw: unknown): Ledger | null {
  if (typeof raw !== "object" || raw === null) return null;
  const body = raw as Record<string, unknown>;
  if (typeof body.week !== "object" || body.week === null) return null;
  if (typeof body.total !== "object" || body.total === null) return null;
  return {
    week: body.week as Week,
    tasks: list<LedgerRow>(body.tasks),
    agents: list<LedgerRow>(body.agents),
    days: list<LedgerRow>(body.days),
    total: body.total as LedgerRow,
    flags: list<Flag>(body.flags),
  };
}

/** Dollars to the cent; "n/a" when nothing reported a cost. */
export function money(value: number | null): string {
  if (value === null) return "n/a";
  return `$${value.toFixed(2)}`;
}

/** A token count in a few characters: 950, 12.3k, 4.56M. */
export function tokenCount(value: number): string {
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${Number((value / 1000).toPrecision(3))}k`;
  return `${Number((value / 1_000_000).toPrecision(3))}M`;
}

/** Every token of a row: input, output and both kinds of cache. */
export function allTokens(tokens: Tokens): number {
  return tokens.in + tokens.out + tokens.cache_read + tokens.cache_write;
}
