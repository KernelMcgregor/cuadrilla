// The Usage view (ADR 0015), as docs/design/20 draws it: what this week or this month was spent on,
// its chats, its agents' time and the workflow that costs least per merged chat; the days by program,
// the costliest chats, and the limits. Then every chat, model and workflow, and the budgets. agentd
// gives the period (`/api/usage`), the ledger (`/api/ledger`: the weekly limit, all chats, the flags)
// and the spend by model (`/api/cost`). Before the first turn, the same frame holds zeros and an empty
// chart (docs/design/28). Plans that don't bill per token are shown at API prices, as the programs
// report them.

import { type ReactNode, useCallback, useRef, useState } from "react";

import { problem } from "../chats/api";
import { List, ListRow } from "../design/List";
import { Button } from "../design/Button";
import { Empty } from "../design/Empty";
import { allTokens, asLedger, money, tokenCount, type Ledger, type LedgerRow } from "../ledger/ledger";
import { modelName, programLabel } from "../chats/models";
import type { SectionTitle } from "../settings/SettingsDialog";
import type { ProviderView } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { workflowTitle } from "../workflows/library";
import { Budgets } from "./Budgets";
import {
  allTime,
  asReport,
  asUsage,
  bars,
  costless,
  COST_PATH,
  dayLabel,
  nothingSpent,
  periodStart,
  rangeLabel,
  timeWords,
  toCsv,
  usagePath,
  weekDays,
  type Budget,
  type Period,
  type Report,
  type Usage,
  type UsedWorkflow,
} from "./usage";
import { useRefresh } from "./useRefresh";

type Shown = Period | "chats" | "models" | "workflows" | "budgets";

const SHOWN: [Shown, string][] = [
  ["week", "This week"],
  ["month", "This month"],
  ["chats", "By chat"],
  ["models", "By model"],
  ["workflows", "By workflow"],
  ["budgets", "Budgets and alerts"],
];

export function UsageView({
  onOpenSettings,
  onStartChat,
}: {
  onOpenSettings(section: SectionTitle): void;
  onStartChat(): void;
}) {
  const [shown, setShown] = useState<Shown>("week");
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const { state } = useLiveState();
  const project = state?.projects[0]?.name ?? null;
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const read = useCallback(async () => {
    // Only the last read counts: one for the period shown before may answer after it.
    const ticket = ++latest.current;
    try {
      const next = asLedger(await window.openfleet.agentd.call("GET", "/api/ledger"));
      if (next === null || ticket !== latest.current) return;
      setLedger(next);
      if (shown === "models") {
        const next = asReport(await window.openfleet.agentd.call("GET", COST_PATH));
        if (ticket !== latest.current) return;
        setReport(next);
      } else if (shown !== "chats") {
        const since =
          shown === "workflows"
            ? allTime()
            : periodStart(shown === "month" ? "month" : "week", next.week.start);
        const used = asUsage(await window.openfleet.agentd.call("GET", usagePath(since)));
        if (ticket !== latest.current) return;
        setUsage(used);
      }
      setError(null);
    } catch (failure) {
      if (ticket === latest.current) setError(problem(failure));
    }
  }, [shown]);
  const { running } = useRefresh(read);
  /** Shows another page, and lets no read of the one before it answer any more. */
  const show = (next: Shown) => {
    if (next === shown) return;
    latest.current += 1;
    setReport(null);
    setUsage(null);
    setShown(next);
  };
  /** There is nothing to show under an error. */
  const unread =
    ledger === null ||
    (shown === "models" ? report === null : shown !== "chats" && usage === null);
  const start = (
    <Button variant="primary" disabled={!running} onClick={onStartChat}>
      Start a chat
    </Button>
  );

  return (
    <div className="usage-view" data-stale={!running}>
      <aside className="usage-side" aria-label="Usage periods">
        <h2 id="view-usage">Usage</h2>
        <List label="Show">
          {SHOWN.map(([id, title]) => (
            <ListRow
              key={id}
              title={title}
              selected={id === shown}
              onClick={() => show(id)}
            />
          ))}
        </List>
      </aside>
      <section className="usage-main" aria-label={SHOWN.find(([id]) => id === shown)?.[1]}>
        {!running && <p className="stale">The service is not running; this may be out of date.</p>}
        {error !== null && !unread && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {unread && error !== null ? (
          <Empty
            icon="usage"
            failed
            action={
              <Button variant="primary" onClick={() => void read()}>
                Try again
              </Button>
            }
          >
            Usage couldn&rsquo;t be loaded. {error}
          </Empty>
        ) : ledger === null ? (
          <p className="placeholder">Reading the spend…</p>
        ) : shown === "budgets" ? (
          usage === null ? (
            <p className="placeholder">Reading the budgets…</p>
          ) : (
            <Budgets
              budgets={usage.budgets}
              project={project}
              running={running}
              onChanged={read}
            />
          )
        ) : nothingSpent(ledger) && shown !== "week" && shown !== "month" ? (
          <Empty icon="usage" action={start}>
            {NOTHING}
          </Empty>
        ) : shown === "chats" ? (
          <Chats rows={ledger.tasks} />
        ) : unread ? (
          <p className="placeholder">Reading the spend…</p>
        ) : shown === "models" ? (
          report !== null && <Models report={report} providers={state?.providers ?? []} />
        ) : usage === null ? null : shown === "workflows" ? (
          <Workflows rows={usage.workflows} />
        ) : nothingSpent(ledger) ? (
          <NoUsage
            period={shown}
            days={shown === "week" ? weekDays(ledger.week.start) : usage.days}
            action={start}
          />
        ) : (
          <PeriodUsage
            period={shown}
            ledger={ledger}
            usage={usage}
            providers={state?.providers ?? []}
            onOpenLimits={() => onOpenSettings("Usage and limits")}
            onOpenBudgets={() => show("budgets")}
          />
        )}
      </section>
    </div>
  );
}

const NOTHING = "Spend shows here after your first chat.";

const headingOf = (period: Period) =>
  period === "week" ? "Usage this week" : "Usage this month";

/** A period before any chat has run. */
function NoUsage({
  period,
  days,
  action,
}: {
  period: Period;
  days: string[];
  action: ReactNode;
}) {
  const first = days[0];
  const last = days.at(-1);
  return (
    <>
      <header className="usage-header">
        <h3>{headingOf(period)}</h3>
        {first !== undefined && last !== undefined && <p>{rangeLabel(first, last)}</p>}
      </header>
      <div className="usage-tiles" data-empty>
        <Tile label="Spent" value={money(0)} />
        <Tile label="Chats" value="0" />
        <Tile label="Agent time" value="0 m" />
        <Tile label="Cheapest per merged PR" value="—" />
      </div>
      <section className="usage-card usage-chart" aria-label="Spend by day" data-empty>
        <h4>Spend by day</h4>
        <EmptyChart days={days} period={period}>
          <p>{NOTHING}</p>
          {action}
        </EmptyChart>
      </section>
    </>
  );
}

/** The chart's frame without a bar: its lines, the days under them, and what it says over them. */
function EmptyChart({
  days,
  period,
  children,
}: {
  days: string[];
  period: Period;
  children: ReactNode;
}) {
  return (
    <div className="usage-frame">
      <div className="usage-frame-lines">{children}</div>
      <ol aria-hidden>
        {days.map((each, at) => {
          const [weekday, number] = dayLabel(each).split(" ");
          // A month has no room for the name of every day.
          return <li key={each}>{period === "week" ? weekday : at % 5 === 0 ? number : ""}</li>;
        })}
      </ol>
    </div>
  );
}

function PeriodUsage({
  period,
  ledger,
  usage,
  providers,
  onOpenLimits,
  onOpenBudgets,
}: {
  period: Period;
  ledger: Ledger;
  usage: Usage;
  providers: readonly ProviderView[];
  onOpenLimits(): void;
  onOpenBudgets(): void;
}) {
  // A week shows whole, its days to come too.
  const days = period === "week" ? weekDays(ledger.week.start) : usage.days;
  const first = days[0];
  const last = days.at(-1);
  const named = (program: string) =>
    programLabel(providers.find((each) => each.name === program), program);
  const without = costless(usage).map(named);
  const { cheapest } = usage;
  return (
    <>
      <header className="usage-header" data-export>
        <h3>{headingOf(period)}</h3>
        {first !== undefined && last !== undefined && <p>{rangeLabel(first, last)}</p>}
        <Button onClick={() => save(`usage-${usage.since}.csv`, toCsv(usage))}>Export CSV</Button>
      </header>
      <div className="usage-tiles">
        <Tile
          label="Spent"
          value={money(usage.total.cost_usd ?? 0)}
          note={
            without.length === 0
              ? "plan usage at API prices"
              : `at API prices, without ${without.join(" and ")}`
          }
        />
        <Tile label="Chats" value={String(usage.chats.length)} note={`${usage.merged} merged`} />
        <Tile
          label="Agent time"
          value={timeWords(usage.seconds)}
          note={`across ${usage.agents} ${usage.agents === 1 ? "agent" : "agents"}`}
        />
        <Tile
          label="Cheapest per merged PR"
          value={cheapest === null ? "—" : workflowTitle(cheapest.name)}
          note={cheapest === null ? "none merged yet" : `${money(cheapest.per_merge_usd)} average`}
        />
      </div>
      <div className="usage-panels">
        <section className="usage-card usage-chart" aria-label="By day">
          <DayChart usage={usage} days={days} period={period} named={named} />
          <TopChats usage={usage} />
        </section>
        <Limits
          ledger={ledger}
          budgets={usage.budgets}
          onOpenLimits={onOpenLimits}
          onOpenBudgets={onOpenBudgets}
        />
      </div>
    </>
  );
}

/** Saves a file from the page: the system asks where, or puts it in Downloads. */
function save(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <section className="usage-tile" role="group" aria-label={label}>
      <p>{label}</p>
      <strong>{value}</strong>
      {note !== undefined && <p className="usage-note">{note}</p>}
    </section>
  );
}

/** Each day's spend, stacked by program. Each bar's title says what it holds. */
function DayChart({
  usage,
  days,
  period,
  named,
}: {
  usage: Usage;
  days: readonly string[];
  period: Period;
  named(program: string): string;
}) {
  const { unit, bars: drawn } = bars(usage, days);
  const top = Math.max(0, ...drawn.map((each) => each.total));
  const words = (value: number) => (unit === "usd" ? money(value) : `${tokenCount(value)} tokens`);
  return (
    <>
      <header>
        <h4>By day</h4>
        {usage.programs.length > 0 && (
          <ul className="usage-legend" aria-label="Legend">
            {usage.programs.map((program, at) => (
              <li key={program}>
                <span className="usage-swatch" data-program={Math.min(at + 1, PROGRAMS)} />
                {named(program)}
              </li>
            ))}
            {unit === "tokens" && <li className="usage-unit">in tokens</li>}
          </ul>
        )}
      </header>
      {top === 0 ? (
        <EmptyChart days={[...days]} period={period}>
          <p>No spend this {period}.</p>
        </EmptyChart>
      ) : (
        <ol className="usage-bars">
          {drawn.map((each, at) => {
            const [weekday, number] = dayLabel(each.day).split(" ");
            const said = `${dayLabel(each.day)}: ${words(each.total)}`;
            return (
              <li
                key={each.day}
                aria-label={said}
                title={[
                  said,
                  ...usage.programs
                    .map((program, n) => [program, each.values[n]] as const)
                    .filter(([, value]) => value > 0)
                    .map(([program, value]) => `${named(program)} ${words(value)}`),
                ].join("\n")}
              >
                <span className="usage-bar">
                  {each.values.map((value, n) =>
                    value > 0 ? (
                      <span
                        key={usage.programs[n]}
                        className="usage-segment"
                        data-program={Math.min(n + 1, PROGRAMS)}
                        style={{ height: `${(value / top) * 100}%` }}
                      />
                    ) : null,
                  )}
                </span>
                {/* A month has no room for the name of every day. */}
                <span className="usage-day">
                  {period === "week" ? weekday : at % 5 === 0 ? number : ""}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}

/** How many programs have a colour of their own; any after them share the last. */
const PROGRAMS = 5;
const TOP = 5;

function TopChats({ usage }: { usage: Usage }) {
  const top = usage.chats.slice(0, TOP);
  if (top.length === 0) return null;
  return (
    <table className="usage-top">
      <caption>Top chats</caption>
      <tbody>
        {top.map((chat) => (
          <tr key={chat.id}>
            <th scope="row">{chat.title}</th>
            <td>{chat.workflow === null ? "" : workflowTitle(chat.workflow)}</td>
            <td>{chat.cost_usd === null ? `${tokenCount(chat.tokens)} tokens` : money(chat.cost_usd)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const PERIODS = { day: "today", month: "this month", total: "in all" } as const;

/** The limits you set, how much of each is used, and what needs a look. No program reports its
 *  plan's own limit. */
function Limits({
  ledger: { week, flags },
  budgets,
  onOpenLimits,
  onOpenBudgets,
}: {
  ledger: Ledger;
  budgets: readonly Budget[];
  onOpenLimits(): void;
  onOpenBudgets(): void;
}) {
  const alerts = [...new Set(budgets.map((budget) => budget.warn_at))].sort((a, b) => a - b);
  return (
    <section className="usage-card usage-limits" aria-label="Limits">
      <h4>Limits</h4>
      {week.limit_usd !== null && (
        <Meter name="Weekly limit" used={week.percent ?? 0} near={80} said="resets Mon" />
      )}
      {budgets.map((budget) => (
        <Meter
          key={budget.project ?? ""}
          name={`${budget.project ?? "All projects"} · budget`}
          used={budget.percent ?? 0}
          near={budget.warn_at}
          said={`of ${money(budget.amount_usd)} ${PERIODS[budget.period]}`}
        />
      ))}
      {week.limit_usd === null && budgets.length === 0 && <p className="usage-note">No limit is set.</p>}
      <p className="usage-alerts">
        {alerts.length > 0 && <>Alerts at {alerts.map((at) => `${at}%`).join(" and ")}. </>}
        <Button variant="link" onClick={onOpenLimits}>
          {week.limit_usd === null ? "Set a limit" : "Change the limit"}
        </Button>{" "}
        <Button variant="link" onClick={onOpenBudgets}>
          {budgets.length === 0 ? "Set a budget" : "Budgets"}
        </Button>
      </p>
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
  );
}

function Meter({ name, used, near, said }: { name: string; used: number; near: number; said: string }) {
  return (
    <div className="usage-meter">
      <p>
        <span>{name}</span>
        <span>
          {used}% · {said}
        </span>
      </p>
      <progress
        aria-label={`${name} used`}
        max={100}
        value={Math.min(used, 100)}
        data-state={used >= 100 ? "over" : used >= near ? "near" : undefined}
      />
    </div>
  );
}

function Workflows({ rows }: { rows: readonly UsedWorkflow[] }) {
  return (
    <section className="usage-card" aria-label="Every workflow">
      <h4>Every workflow, all recorded spend</h4>
      {rows.length === 0 ? (
        <p className="placeholder">No recorded spend yet.</p>
      ) : (
        <table className="usage-table" aria-label="Spend by workflow">
          <thead>
            <tr>
              <th scope="col">Workflow</th>
              <th scope="col">Chats</th>
              <th scope="col">Merged</th>
              <th scope="col">Per merged PR</th>
              <th scope="col">Cost</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.name}>
                <th scope="row">{workflowTitle(row.name)}</th>
                <td>{row.chats}</td>
                <td>{row.merged}</td>
                <td>{row.per_merge_usd === null ? "—" : money(row.per_merge_usd)}</td>
                <td>{money(row.cost_usd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Models({ report, providers }: { report: Report; providers: readonly ProviderView[] }) {
  const title = "Every model, all recorded spend";
  const rows = [...report.rows].sort((a, b) => (b.cost_usd ?? 0) - (a.cost_usd ?? 0));
  const named = (model: string) =>
    modelName(
      providers.find((each) => each.models.some(({ value }) => value === model)),
      model,
    );
  return (
    <section className="usage-card" aria-label={title}>
      <h4>{title}</h4>
      {rows.length === 0 ? (
        <p className="placeholder">No recorded spend yet.</p>
      ) : (
        <SpendTable label="Spend by model" first="Model" rows={rows} total={report.total} named={named} />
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
  named,
}: {
  label: string;
  first: string;
  rows: LedgerRow[];
  total?: LedgerRow;
  agents?: boolean;
  /** What a row's label is called; the label itself is then on the hover. */
  named?(label: string): string;
}) {
  const row = (each: LedgerRow, name: string, title?: string) => (
    <tr key={`${each.removed}:${each.project}:${each.key}`} data-removed={each.removed}>
      <th scope="row" title={title}>
        {name}
      </th>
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
  const starred = rows.some((each) => each.unpriced > 0) || (total?.unpriced ?? 0) > 0;
  return (
    <>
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
        <tbody>
          {rows.map((each) =>
            named === undefined ? row(each, each.label) : row(each, named(each.label), each.label),
          )}
        </tbody>
        {total !== undefined && <tfoot>{row(total, "Total")}</tfoot>}
      </table>
      {starred && (
        <p className="usage-note">
          * Some turns reported no cost, so the real cost is higher. A turn is one run of an agent,
          from a message to its answer.
        </p>
      )}
    </>
  );
}
