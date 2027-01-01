// Usage > Budgets and alerts: the weekly limit, and the folder's budget (docs/configuration.md):
// its amount, its period, the percent that alerts you, and whether new work stops once it is spent.
// A budget for every project is set on the command line; it shows here, as it counts this folder too.

import { useState, type FormEvent } from "react";

import { problem } from "../chats/api";
import { Setting } from "../design/AppearanceSettings";
import { Button } from "../design/Button";
import { Segmented } from "../design/Segmented";
import { money } from "../ledger/ledger";
import { LimitSettings, parseLimit } from "../settings/LimitSettings";
import type { Budget } from "./usage";

const PERIODS = [
  ["day", "Day"],
  ["month", "Month"],
  ["total", "In all"],
] as const;
const ALERTS = [50, 70, 80, 90] as const;

export function Budgets({
  budgets,
  project,
  running,
  onChanged,
}: {
  budgets: readonly Budget[];
  /** The folder's; null while none is open. */
  project: string | null;
  running: boolean;
  onChanged(): Promise<void>;
}) {
  const own = budgets.find((budget) => project !== null && budget.project === project) ?? null;
  const every = budgets.find((budget) => budget.project === null) ?? null;
  return (
    <section className="usage-budgets" aria-label="Budgets and alerts">
      <h3>Budgets and alerts</h3>
      <LimitSettings />
      {project !== null && (
        <OwnBudget
          key={own === null ? "none" : `${own.amount_usd}`}
          budget={own}
          project={project}
          running={running}
          onChanged={onChanged}
        />
      )}
      {every !== null && (
        <Setting title="All projects" about="Set with budget set, on the command line">
          <p>
            {money(every.spent_usd)} of {money(every.amount_usd)}
          </p>
        </Setting>
      )}
    </section>
  );
}

function OwnBudget({
  budget,
  project,
  running,
  onChanged,
}: {
  budget: Budget | null;
  project: string;
  running: boolean;
  onChanged(): Promise<void>;
}) {
  const [amount, setAmount] = useState(budget === null ? "" : String(budget.amount_usd));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(path: string, body: object) {
    setBusy(true);
    setError(null);
    try {
      await window.openfleet.agentd.call("POST", path, { project, ...body });
      await onChanged();
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }
  const remove = () => send("/api/budgets/remove", {});

  function submit(event: FormEvent) {
    event.preventDefault();
    const given = parseLimit(amount);
    if (given === null) {
      if (budget !== null) void remove();
    } else if (typeof given === "object") setError(given.error);
    else void send("/api/budgets", { amount_usd: given });
  }

  const off = busy || !running;
  // An alert set on the command line stays among the choices.
  const alerts = budget === null || ALERTS.some((at) => at === budget.warn_at)
    ? ALERTS
    : [budget.warn_at, ...ALERTS].sort((a, b) => a - b);
  return (
    <>
      <Setting
        title={`Budget of ${project}`}
        about={budget === null ? "In USD" : `In USD. ${money(budget.spent_usd)} spent.`}
        error={error}
      >
        <form className="limit-form" onSubmit={submit}>
          <input
            aria-label="Budget (USD)"
            inputMode="decimal"
            placeholder="No budget"
            value={amount}
            disabled={off}
            onChange={(event) => setAmount(event.target.value)}
          />
          <Button type="submit" disabled={off}>
            Save
          </Button>
          {budget !== null && (
            <Button disabled={off} onClick={() => void remove()}>
              Remove
            </Button>
          )}
        </form>
      </Setting>
      {budget !== null && (
        <>
          <Setting title="Period" about="When it starts from zero">
            <Segmented
              label="Period"
              options={PERIODS}
              value={budget.period}
              disabled={off}
              onChange={(period) => void send("/api/budgets", { period })}
            />
          </Setting>
          <Setting title="Alert me" about="With a desktop notification">
            <Segmented
              label="Alert me"
              options={alerts.map((at) => [at, `At ${at}%`] as const)}
              value={budget.warn_at}
              disabled={off}
              onChange={(warn_at) => void send("/api/budgets", { warn_at })}
            />
          </Setting>
          <Setting title="When it is spent" about="Agents already at work are never stopped">
            <Segmented
              label="When it is spent"
              options={[
                ["go", "Keep working"],
                ["stop", "Start nothing new"],
              ]}
              value={budget.hard_stop ? "stop" : "go"}
              disabled={off}
              onChange={(what) => void send("/api/budgets", { hard_stop: what === "stop" })}
            />
          </Setting>
        </>
      )}
    </>
  );
}
