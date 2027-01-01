// Settings > Git and GitHub: whether agents may change the status of the folder's GitHub issues,
// which others see (ADR 0015), and whether agents sign their commits and pull requests. The
// Board's columns have the first switch too, for every source at once.

import { useEffect, useState } from "react";

import type { TrackerSettings } from "../../main/trackers";
import { problem } from "../chats/api";
import { Setting } from "../design/AppearanceSettings";
import { Segmented } from "../design/Segmented";
import { ON_OFF, ServiceSwitch } from "./ServiceSwitch";

export function GitSettings() {
  return (
    <div>
      <IssueSettings />
      <ServiceSwitch
        name="attribution"
        title="Attribution"
        about="Agents sign commits and pull requests"
        off
      />
    </div>
  );
}

function IssueSettings() {
  const [settings, setSettings] = useState<TrackerSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let open = true;
    window.openfleet.issues.settings().then(
      (read) => open && setSettings(read),
      (failure: unknown) => open && setError(problem(failure)),
    );
    return () => {
      open = false;
    };
  }, []);

  async function change(agentsWrite: boolean) {
    if (settings === null) return;
    setError(null);
    setSettings({ ...settings, github: { ...settings.github, agentsWrite } });
    try {
      // Read again: the board may have changed the rest since.
      const now = await window.openfleet.issues.settings();
      await window.openfleet.issues.saveSettings({ ...now, github: { ...now.github, agentsWrite } });
    } catch (failure) {
      setSettings(settings);
      setError(problem(failure));
    }
  }

  return (
    <Setting title="GitHub issues" about="Agents change their status" error={error}>
      <Segmented
        label="GitHub issues"
        options={ON_OFF}
        value={settings === null ? null : settings.github.agentsWrite ? "on" : "off"}
        disabled={settings === null}
        onChange={(value) => void change(value === "on")}
      />
    </Setting>
  );
}
