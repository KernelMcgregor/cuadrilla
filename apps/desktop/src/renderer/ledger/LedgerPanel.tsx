// The Token ledger panel: the week's spend against its limit, the flags, and the recorded
// spend per task, agent or day. agentd builds it (`/api/ledger`); it is read when the panel
// opens and again after the live state changes, at most once per REFRESH_MS.

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { useLiveState } from "../tasks/useLiveState";
import {
  allTokens,
  asLedger,
  money,
  tokenCount,
  type Ledger,
  type LedgerRow,
  type Week,
} from "./ledger";

export const REFRESH_MS = 10_000;

type View = "task" | "agent" | "day";

const VIEWS: [View, string][] = [
  ["task", "By task"],
  ["agent", "By agent"],
  ["day", "By day"],
];

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export function LedgerPanel() {
  const { state, running, starts } = useLiveState();
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("task");
  const lastRead = useRef(0);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);

  const read = useCallback(async () => {
    lastRead.current = Date.now();
    try {
      const next = asLedger(await window.openfleet.agentd.call("GET", "/api/ledger"));
      if (next !== null) setLedger(next);
      setError(null);
    } catch (failure) {
      setError(message(failure));
    }
  }, []);

  useEffect(() => {
    void read();
  }, [read, starts]);

  useEffect(
    () => () => {
      if (pending.current !== null) clearTimeout(pending.current);
    },
    [],
  );

  // A new live state means turns may have ended: read again, but not more than once per
  // REFRESH_MS, since the state changes with every event of every agent.
  useEffect(() => {
    if (state === null || pending.current !== null) return;
    const wait = Math.max(0, lastRead.current + REFRESH_MS - Date.now());
    pending.current = setTimeout(() => {
      pending.current = null;
      void read();
    }, wait);
  }, [state, read]);

  if (ledger === null) {
    return error !== null ? (
      <p className="error" role="alert">
        {error}
      </p>
    ) : (
      <p className="placeholder">Reading the ledger…</p>
    );
  }
  const rows = { task: ledger.tasks, agent: ledger.agents, day: ledger.days }[view];
  return (
    <div className="ledger" data-stale={!running}>
      {!running && <p className="stale">The service is not running; this may be out of date.</p>}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <WeekBox week={ledger.week} onChanged={read} />
      {ledger.flags.length > 0 && (
        <ul className="flags" aria-label="Flags">
          {ledger.flags.map((flag) => (
            <li key={`${flag.kind}:${flag.agent_id}`} data-kind={flag.kind}>
              {flag.text}
            </li>
          ))}
        </ul>
      )}
      <div className="views" role="group" aria-label="Group the spend">
        {VIEWS.map(([name, label]) => (
          <button
            key={name}
            type="button"
            aria-pressed={view === name}
            onClick={() => setView(name)}
          >
            {label}
          </button>
        ))}
      </div>
      <SpendTable view={view} rows={rows} total={view === "day" ? null : ledger.total} />
    </div>
  );
}

function WeekBox({ week, onChanged }: { week: Week; onChanged(): Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const limited = week.limit_usd !== null;

  async function save(limit: number | null) {
    setError(null);
    try {
      await window.openfleet.agentd.call("POST", "/api/ledger/limit", { limit_usd: limit });
      setEditing(false);
      setAmount("");
      await onChanged();
    } catch (failure) {
      setError(message(failure));
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = amount.trim();
    if (text === "") {
      void save(null);
      return;
    }
    // Not a number would reach agentd as null (JSON has no NaN) and remove the limit.
    const limit = Number(text);
    if (!Number.isFinite(limit) || limit <= 0) {
      setError("Enter a positive number of USD.");
      return;
    }
    void save(limit);
  }

  return (
    <section className="week" aria-label="This week">
      <h3>This week, from {week.start}</h3>
      {limited ? (
        <>
          <p>
            {money(week.spent_usd)} of {money(week.limit_usd)} ({week.percent} %)
          </p>
          <progress max={100} value={Math.min(week.percent ?? 0, 100)} />
        </>
      ) : (
        <p>{money(week.spent_usd)} reported; no weekly limit set.</p>
      )}
      {limited && !editing ? (
        <button type="button" onClick={() => setEditing(true)}>
          Change limit
        </button>
      ) : (
        <form onSubmit={submit}>
          <label>
            Weekly limit (USD)
            <input
              inputMode="decimal"
              value={amount}
              placeholder={limited ? String(week.limit_usd) : ""}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
          <button type="submit">Save</button>
          {limited && (
            <>
              <button type="button" onClick={() => void save(null)}>
                Remove
              </button>
              <button type="button" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </>
          )}
        </form>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function SpendTable({
  view,
  rows,
  total,
}: {
  view: View;
  rows: LedgerRow[];
  total: LedgerRow | null;
}) {
  if (rows.length === 0) return <p className="placeholder">No recorded spend yet.</p>;
  return (
    <table className="spend" aria-label={`Spend by ${view}`}>
      <thead>
        <tr>
          <th scope="col">{{ task: "Task", agent: "Agent", day: "Day" }[view]}</th>
          {view === "task" && <th scope="col">Agents</th>}
          <th scope="col">Turns</th>
          <th scope="col">In</th>
          <th scope="col">Out</th>
          <th scope="col">Cache read</th>
          <th scope="col">Cache write</th>
          <th scope="col">Cost</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <SpendRow key={`${row.removed}:${row.project}:${row.key}`} view={view} row={row} />
        ))}
      </tbody>
      {total !== null && (
        <tfoot>
          <SpendRow view={view} row={{ ...total, label: "Total" }} />
        </tfoot>
      )}
    </table>
  );
}

function SpendRow({ view, row }: { view: View; row: LedgerRow }) {
  return (
    <tr data-removed={row.removed}>
      <th scope="row" title={`${tokenCount(allTokens(row.tokens))} tokens`}>
        {row.label}
        {view !== "day" && row.project !== null && <span className="project">{row.project}</span>}
      </th>
      {view === "task" && <td>{row.agents ?? ""}</td>}
      <td>{row.turns ?? "?"}</td>
      <td>{tokenCount(row.tokens.in)}</td>
      <td>{tokenCount(row.tokens.out)}</td>
      <td>{tokenCount(row.tokens.cache_read)}</td>
      <td>{tokenCount(row.tokens.cache_write)}</td>
      <td>
        {money(row.cost_usd)}
        {row.unpriced > 0 && (
          <span className="unpriced" title={`${row.unpriced} turns without a reported cost`}>
            *
          </span>
        )}
      </td>
    </tr>
  );
}
