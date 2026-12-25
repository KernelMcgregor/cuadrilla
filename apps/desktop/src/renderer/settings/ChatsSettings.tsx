// Settings > Chats and Settings > Advanced: when the folder's chats and agents are put away, and
// when a long conversation is compacted. Each is the folder's own value over yours
// (`POST /api/settings`, docs/configuration.md); Default takes yours, or the service's.

import { useEffect, useState } from "react";

import { problem } from "../chats/api";
import { folderValue, withFolderValue, yourValue } from "../chats/models";
import { Setting } from "../design/AppearanceSettings";
import { Select } from "../design/Select";
import { useLiveState } from "../tasks/useLiveState";

interface Timed {
  key: "done_after_days" | "archive_after_hours" | "compact_at_tokens";
  title: string;
  about: string;
  /** The service's own, with none stored (settings.py). */
  otherwise: number;
  choices: readonly number[];
  words(value: number): string;
}

const count = (value: number, unit: string) => `${value} ${unit}${value === 1 ? "" : "s"}`;

const DONE: Timed = {
  key: "done_after_days",
  title: "Move to Done",
  about: "Chats in review that nobody touches",
  otherwise: 14,
  choices: [3, 7, 14, 30, 0],
  words: (days) => (days === 0 ? "Never" : `After ${count(days, "day")}`),
};

const ARCHIVE: Timed = {
  key: "archive_after_hours",
  title: "Archive idle agents",
  about: "Once their work is safe",
  otherwise: 24,
  choices: [6, 24, 48, 168, 0],
  words: (hours) =>
    hours === 0
      ? "Never"
      : `After ${hours >= 48 && hours % 24 === 0 ? count(hours / 24, "day") : count(hours, "hour")}`,
};

const COMPACT: Timed = {
  key: "compact_at_tokens",
  title: "Compact conversations",
  about: "When an agent's context passes this size",
  otherwise: 256_000,
  choices: [128_000, 256_000, 512_000, 0],
  words: (tokens) => (tokens === 0 ? "Never" : `${(tokens / 1000).toLocaleString("en")}k tokens`),
};

export function ChatsSettings() {
  return (
    <div>
      <FolderChoice setting={DONE} />
      <FolderChoice setting={ARCHIVE} />
    </div>
  );
}

export function AdvancedSettings() {
  return <FolderChoice setting={COMPACT} />;
}

function FolderChoice({ setting }: { setting: Timed }) {
  const { key, title, about, otherwise, choices, words } = setting;
  const { state, running } = useLiveState();
  const [pending, setPending] = useState<{ value: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const project = state?.projects[0]?.name;
  const stored = project === undefined ? null : folderValue(state, project, key);

  // Once the live state has the change, it shows it.
  useEffect(() => {
    if (pending !== null && pending.value === stored) setPending(null);
  }, [pending, stored]);

  async function change(value: number | null) {
    if (project === undefined) return;
    setError(null);
    setPending({ value });
    try {
      await window.openfleet.agentd.call(
        "POST",
        "/api/settings",
        withFolderValue(state, project, key, value),
      );
    } catch (failure) {
      setPending(null);
      setError(problem(failure));
    }
  }

  const value = pending === null ? stored : pending.value;
  // A value set on the command line stays choosable.
  const offered = value === null || choices.includes(value) ? choices : [value, ...choices];
  return (
    <Setting title={title} about={about} error={error}>
      <Select
        aria-label={title}
        value={value === null ? "" : String(value)}
        disabled={!running || project === undefined}
        onChange={({ target }) => void change(target.value === "" ? null : Number(target.value))}
      >
        <option value="">Default ({words(yourValue(state, key) ?? otherwise).toLowerCase()})</option>
        {offered.map((each) => (
          <option key={each} value={each}>
            {words(each)}
          </option>
        ))}
      </Select>
    </Setting>
  );
}
