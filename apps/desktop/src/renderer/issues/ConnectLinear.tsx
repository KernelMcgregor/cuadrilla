// Turns Linear on for the folder (ADR 0015): its team's key and an API key. The key goes to the
// keychain and never comes back; one already kept needn't be given again.

import { type FormEvent, useEffect, useState } from "react";

import { isTeamKey } from "../../main/issueRules";
import type { TrackerSettings } from "../../main/trackers";
import { problem } from "../chats/api";
import { Button } from "../design/Button";
import { Field } from "../design/Field";

export function ConnectLinear({ onClose }: { onClose(): void }) {
  const [team, setTeam] = useState("");
  const [key, setKey] = useState("");
  const [kept, setKept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    window.openfleet.issues
      .hasLinearKey()
      .then((has) => current && setKept(has))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, []);

  async function connect(event: FormEvent) {
    event.preventDefault();
    const name = team.trim().toUpperCase();
    if (!isTeamKey(name)) {
      setError(`${name || "An empty key"} isn't a Linear team key, such as ENG.`);
      return;
    }
    if (!kept && key.trim() === "") {
      setError("Linear needs an API key.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (key.trim() !== "") await window.openfleet.issues.saveLinearKey(key.trim());
      const settings: TrackerSettings = await window.openfleet.issues.settings();
      await window.openfleet.issues.saveSettings({
        ...settings,
        linear: { ...settings.linear, on: true, team: name },
      });
      await window.openfleet.issues.refresh();
      onClose();
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="connect-linear" aria-label="Connect Linear" onSubmit={connect}>
      <Field label="Team key">
        <input value={team} placeholder="ENG" onChange={(event) => setTeam(event.target.value)} />
      </Field>
      <Field label="API key">
        <input
          type="password"
          value={key}
          placeholder={kept ? "Saved key" : undefined}
          autoComplete="off"
          onChange={(event) => setKey(event.target.value)}
        />
      </Field>
      {error !== null && (
        <p className="source-error" role="alert">
          {error}
        </p>
      )}
      <div className="issue-actions">
        <Button variant="primary" type="submit" disabled={busy}>
          Connect
        </Button>
        <Button variant="ghost" onClick={() => onClose()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
