// An on/off setting of yours, kept by the service for every folder (`POST /api/settings/switch`).
// It shows the choice at once, and goes back when the service refuses it.

import { useEffect, useState } from "react";

import { problem } from "../chats/api";
import { Setting } from "../design/AppearanceSettings";
import { Segmented } from "../design/Segmented";
import { useLiveState } from "../tasks/useLiveState";

export const ON_OFF = [
  ["on", "On"],
  ["off", "Off"],
] as const;

export function ServiceSwitch({
  name,
  title,
  about,
}: {
  /** The setting, on unless it is stored as false (`settings.SWITCHES`). */
  name: "keep_awake" | "desktop_notifications";
  title: string;
  about: string;
}) {
  const { state, running } = useLiveState();
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stored = state?.settings?.global?.[name] !== false;

  // Once the live state has the change, it shows it.
  useEffect(() => {
    if (pending === stored) setPending(null);
  }, [pending, stored]);

  async function change(on: boolean) {
    setError(null);
    setPending(on);
    try {
      await window.openfleet.agentd.call("POST", "/api/settings/switch", { key: name, on });
    } catch (failure) {
      setPending(null);
      setError(problem(failure));
    }
  }

  return (
    <Setting title={title} about={about} error={error}>
      <Segmented
        label={title}
        options={ON_OFF}
        value={state === null ? null : (pending ?? stored) ? "on" : "off"}
        disabled={!running || state === null}
        onChange={(value) => void change(value === "on")}
      />
    </Setting>
  );
}
