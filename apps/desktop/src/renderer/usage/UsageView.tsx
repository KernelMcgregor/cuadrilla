// The Usage view (ADR 0015): the spend of this week or this month, by day and by model, against
// the weekly limit; and the spend of every chat and of every model. agentd's ledger
// (`/api/ledger`) gives the week, its limit, the chats and the flags; its cost report
// (`/api/cost`) the spend per day and model. Plans that don't bill per token are shown at API
// prices, as the programs report them.

import { useCallback, useRef, useState } from "react";

import { problem } from "../chats/api";
import { List, ListRow } from "../design/List";
import { Button } from "../design/Button";
import { allTokens, asLedger, money, tokenCount, type Ledger, type LedgerRow } from "../ledger/ledger";
import type { SectionTitle } from "../settings/SettingsDialog";
import {
  asReport,
  costPath,
  dayLabel,
  periodStart,
  rangeLabel,
  stacks,
  type Period,
  type Report,
} from "./usage";
import { useRefresh } from "./useRefresh";

type Shown = Period | "chats" | "models";

const SHOWN: [Shown, string][] = [
  ["week", "This week"],
  ["month", "This month"],
  ["chats", "By chat"],
  ["models", "By model"],
];

export function UsageView({ onOpenSettings }: { onOpenSettings(section: SectionTitle): void }) {
  const [shown, setShown] = useState<Shown>("week");
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const read = useCallback(async () => {
    // Only the last read counts: one for the period shown before may answer after it.
    const ticket = ++latest.current;
    try {
      const next = asLedger(await window.openfleet.agentd.call("GET", "/api/ledger"));
      if (next === null || ticket !== latest.current) return;
      setLedger(next);
      if (shown === "chats") return;
      const since = shown === "models" ? null : periodStart(shown, next.week.start);
      const report = asReport(await window.openfleet.agentd.call("GET", costPath(since)));
      if (ticket !== latest.current) return;
      setReport(report);
      setError(null);
    } catch (failure) {
      if (ticket === latest.current) setError(problem(failure));
    }
  }, [shown]);
  const { running } = useRefresh(read);

  return (
    <div className="usage-view" data-stale={!running}>
      <aside className="usage-side" aria-label="Usage periods">
        <List label="Show">
          {SHOWN.map(([id, title]) => (
            <ListRow
              key={id}
              title={title}
              selected={id === shown}
              onClick={() => {
                setReport(null);
                setShown(id);
              }}
            />
          ))}
        </List>
      </aside>
      <section className="usage-main" aria-label={SHOWN.find(([id]) => id === shown)?.[1]}>
        {!running && <p className="stale">The service is not running; this may be out of date.</p>}
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {ledger === null ? (
          error === null && <p className="placeholder">Reading the spend…</p>
        ) : shown === "chats" ? (
          <Chats rows={ledger.tasks} />
        ) : report === null ? (
          error === null && <p className="placeholder">Reading the spend…</p>
        ) : shown === "models" ? (
          <Models report={report} title="Every model, all recorded spend" />
        ) : (
          <PeriodUsage
            period={shown}
            ledger={ledger}
            report={report}
            onOpenLimits={() => onOpenSettings("Usage and limits")}
          />
        )}
      </section>
    </div>
  );
}

function PeriodUsage({
  period,
  ledger,
  report,
  onOpenLimits,
}: {
  period: Period;
  ledger: Ledger;
  report: Report;
  onOpenLimits(): void;
}) {
  const { week, flags } = ledger;
  const first = report.days[0];
  const last = report.days.at(-1);
  return (
    <>
      <header className="usage-header">
        <h3>{period === "week" ? "Usage this week" : "Usage this month"}</h3>
        {first !== undefined && last !== undefined && <p>{rangeLabel(first, last)}</p>}
      </header>
      <div className="usage-tiles">
        <Tile
          label="Spent"
          value={money(report.total.cost_usd)}
          note="plan usage at API prices"
          unpriced={report.total.unpriced}
        />
        <Tile label="Turns" value={String(report.total.turns ?? "?")} />
        <Tile label="Tokens" value={tokenCount(allTokens(report.total.tokens))} />
      </div>
      <div className="usage-panels">
        <DayChart report={report} />
        <section className="usage-card" aria-label="Limits">
          <h4>Limits</h4>
          {week.limit_usd === null ? (
            <p className="usage-note">No weekly limit is set.</p>
          ) : (
            <div className="usage-meter">
              <p>
                <span>Weekly limit</span>
                <span>
                  {money(week.spent_usd)} of {money(week.limit_usd)} ({week.percent} %)
                </span>
              </p>
              <progress
                aria-label="Weekly limit used"
                max={100}
                value={Math.min(week.percent ?? 0, 100)}
                data-over={(week.percent ?? 0) >= 100}
              />
            </div>
          )}
          <Button variant="link" onClick={onOpenLimits}>
            {week.limit_usd === null ? "Set a limit" : "Change the limit"}
          </Button>
          {flags.length > 0 && (
            <>
              <h4>Needs a look</h4>
              <ul className="usage-flags" aria-label="Flags">
                {flags.map((flag) => (
                  <li key={`${flag.kind}:${flag.agent_id}`}>{flag.text}</li>
                ))}
              </ul>
            </>
          )}
        </section>
      </div>
      <Models report={report} title="By model" />
    </>
  );
}

function Tile({
  label,
  value,
  note,
  unpriced = 0,
}: {
  label: string;
  value: string;
  note?: string;
  unpriced?: number;
}) {
  return (
    <section className="usage-tile" aria-label={label}>
      <p>{label}</p>
      <strong>{value}</strong>
      {note !== undefined && <p className="usage-note">{note}</p>}
      {unpriced > 0 && <p className="usage-note">{unpriced} turns without a reported cost</p>}
    </section>
  );
}

/** The spend of each day, stacked by model: the models that cost most, then Other. Each bar's
 *  title says what it holds; the By model table below holds the same figures as text. */
function DayChart({ report }: { report: Report }) {
  const { names, days } = stacks(report);
  const top = Math.max(0, ...days.map((each) => each.total));
  return (
    <section className="usage-card usage-chart" aria-label="By day">
      <header>
        <h4>By day</h4>
        {names.length > 1 && (
          <ul className="usage-legend" aria-label="Legend">
            {names.map((name, at) => (
              <li key={name}>
                <span className="usage-swatch" data-series={at + 1} /> {name}
              </li>
            ))}
          </ul>
        )}
      </header>
      {top === 0 ? (
        <p className="placeholder">No spend reported in this period.</p>
      ) : (
        <ol className="usage-bars">
          {days.map((each) => (
            <li
              key={each.day}
              aria-label={`${dayLabel(each.day)}: ${money(each.total)}`}
              title={[
                `${dayLabel(each.day)}: ${money(each.total)}`,
                ...names
                  .map((name, at) => [name, each.values[at]] as const)
                  .filter(([, value]) => value > 0)
                  .map(([name, value]) => `${name} ${money(value)}`),
              ].join("\n")}
            >
              <span className="usage-bar">
                {each.values.map((value, at) =>
                  value > 0 ? (
                    <span
                      key={names[at]}
                      className="usage-segment"
                      data-series={at + 1}
                      style={{ height: `${(value / top) * 100}%` }}
                    />
                  ) : null,
                )}
              </span>
              <span className="usage-day">{dayLabel(each.day)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Models({ report, title }: { report: Report; title: string }) {
  const rows = [...report.rows].sort((a, b) => (b.cost_usd ?? 0) - (a.cost_usd ?? 0));
  return (
    <section className="usage-card" aria-label={title}>
      <h4>{title}</h4>
      {rows.length === 0 ? (
        <p className="placeholder">No recorded spend yet.</p>
      ) : (
        <SpendTable label="Spend by model" first="Model" rows={rows} total={report.total} />
      )}
    </section>
  );
}

function Chats({ rows }: { rows: LedgerRow[] }) {
  const sorted = [...rows].sort((a, b) => (b.cost_usd ?? 0) - (a.cost_usd ?? 0));
  return (
    <section className="usage-card" aria-label="Every chat, all recorded spend">
      <h4>Every chat, all recorded spend</h4>
      {sorted.length === 0 ? (
        <p className="placeholder">No recorded spend yet.</p>
      ) : (
        <SpendTable label="Spend by chat" first="Chat" rows={sorted} agents />
      )}
    </section>
  );
}

function SpendTable({
  label,
  first,
  rows,
  total,
  agents = false,
}: {
  label: string;
  first: string;
  rows: LedgerRow[];
  total?: LedgerRow;
  agents?: boolean;
}) {
  const row = (each: LedgerRow, name: string) => (
    <tr key={`${each.removed}:${each.project}:${each.key}`} data-removed={each.removed}>
      <th scope="row">{name}</th>
      {agents && <td>{each.agents ?? ""}</td>}
      <td>{each.turns ?? "?"}</td>
      <td>{tokenCount(allTokens(each.tokens))}</td>
      <td>
        {money(each.cost_usd)}
        {each.unpriced > 0 && (
          <span className="unpriced" title={`${each.unpriced} turns without a reported cost`}>
            *
          </span>
        )}
      </td>
    </tr>
  );
  return (
    <table className="usage-table" aria-label={label}>
      <thead>
        <tr>
          <th scope="col">{first}</th>
          {agents && <th scope="col">Agents</th>}
          <th scope="col">Turns</th>
          <th scope="col">Tokens</th>
          <th scope="col">Cost</th>
        </tr>
      </thead>
      <tbody>{rows.map((each) => row(each, each.label))}</tbody>
      {total !== undefined && <tfoot>{row(total, "Total")}</tfoot>}
    </table>
  );
}
