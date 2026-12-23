// Overnight mode's switch, in the top bar and in Settings: until a time you choose, agents act
// without asking (docs/overnight.md). Off: a time and Turn on. On: until when, and Turn off.
// The live state brings what agentd says; a change shows at once, from its answer.

import { useEffect, useState, type FormEvent } from "react";

import { problem } from "../chats/api";
import { Button } from "../design/Button";
import type { LiveState } from "../tasks/state";
import {
  DEFAULT_UNTIL,
  parseTime,
  setOvernight,
  timeOfDay,
  type OvernightView,
} from "./overnight";

export const EXPLAIN =
  "Gates pass, plans are approved and questions get the agent's own best guess, each recorded" +
  " for the morning. Worktrees, the merge permission, protected branches, caps, budgets and" +
  " secrets still hold. It turns itself off at the time, with a summary in the Inbox.";

export function OvernightControl({
  state,
  running,
}: {
  state: LiveState | null;
  running: boolean;
}) {
  const [view, setView] = useState<OvernightView | null>(state?.overnight ?? null);
  const [until, setUntil] = useState(DEFAULT_UNTIL);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => setView(state?.overnight ?? null), [state]);

  async function change(on: boolean, time?: string) {
    setBusy(true);
    setError(null);
    try {
      setView(await setOvernight(on, time));
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const time = parseTime(until);
    if (typeof time === "object") setError(time.error);
    else void change(true, time);
  }

  const off = !running || view === null;
  return (
    <div className="overnight-control">
      {view?.on && view.until ? (
        <div className="overnight-on">
          <p role="status">On until {timeOfDay(view.until)}.</p>
          <Button disabled={off || busy} onClick={() => void change(false)}>
            Turn off
          </Button>
        </div>
      ) : (
        <form className="overnight-form" onSubmit={submit}>
          <label>
            Until
            <input
              aria-label="Overnight until"
              placeholder={DEFAULT_UNTIL}
              value={until}
              disabled={off}
              onChange={(event) => setUntil(event.target.value)}
            />
          </label>
          <Button type="submit" variant="primary" disabled={off || busy}>
            Turn on
          </Button>
        </form>
      )}
      {view === null && running && (
        <p className="note">This version of the service has no overnight mode.</p>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
