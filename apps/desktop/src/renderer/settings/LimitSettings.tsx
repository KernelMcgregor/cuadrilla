// Settings > Usage and limits: the weekly spending limit (`/api/ledger/limit`), with this week's
// spend against it. No program reports its plan's limit, so it is entered by hand; the Usage
// view shows how close the week is.

import { useCallback, useEffect, useState, type FormEvent } from "react";

import { problem } from "../chats/api";
import { Setting } from "../design/AppearanceSettings";
import { Button } from "../design/Button";
import { asLedger, money, type Week } from "../ledger/ledger";
import { useLiveState } from "../tasks/useLiveState";

/** The limit typed: a positive number of USD, null for none (an empty field), or what is wrong. */
export function parseLimit(text: string): number | null | { error: string } {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  // Not a number would reach agentd as null (JSON has no NaN) and remove the limit.
  const limit = Number(trimmed);
  if (!Number.isFinite(limit) || limit <= 0) return { error: "Enter a positive number of USD." };
  return limit;
}

export function LimitSettings() {
  const { running, starts } = useLiveState();
  const [week, setWeek] = useState<Week | null>(null);
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async () => {
    try {
      const ledger = asLedger(await window.openfleet.agentd.call("GET", "/api/ledger"));
      if (ledger !== null) {
        setWeek(ledger.week);
        setAmount(ledger.week.limit_usd === null ? "" : String(ledger.week.limit_usd));
      }
      setError(null);
    } catch (failure) {
      setError(problem(failure));
    }
  }, []);

  useEffect(() => {
    void read();
  }, [read, starts]);

  async function save(limit: number | null) {
    setError(null);
    try {
      await window.openfleet.agentd.call("POST", "/api/ledger/limit", { limit_usd: limit });
      await read();
    } catch (failure) {
      setError(problem(failure));
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const limit = parseLimit(amount);
    if (limit !== null && typeof limit === "object") setError(limit.error);
    else void save(limit);
  }

  const spent =
    week === null
      ? "Spend is read from the service."
      : week.limit_usd === null
        ? `${money(week.spent_usd)} this week, with no limit.`
        : `${money(week.spent_usd)} of ${money(week.limit_usd)} this week (${week.percent} %).`;

  return (
    <div>
      <Setting title="Weekly limit" about={`In USD, from Monday. ${spent}`}>
        <form className="limit-form" onSubmit={submit}>
          <input
            aria-label="Weekly limit (USD)"
            inputMode="decimal"
            placeholder="No limit"
            value={amount}
            disabled={!running || week === null}
            onChange={(event) => setAmount(event.target.value)}
          />
          <Button type="submit" disabled={!running || week === null}>
            Save
          </Button>
          {week?.limit_usd != null && (
            <Button disabled={!running} onClick={() => void save(null)}>
              Remove
            </Button>
          )}
        </form>
      </Setting>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
