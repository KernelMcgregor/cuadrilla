// Automation profiles (ADR 0026) as the service keeps them (`/api/automation`): the preset and
// the dials that hold for the owner's defaults, a project or a chat, and how to change them. Every
// screen that shows one reads it again when one was changed in this window, and when the window
// gets the focus: another window may have changed the defaults.

import { useCallback, useEffect, useRef, useState } from "react";

import { problem } from "../chats/api";
import type { Choice } from "../chats/ChatSettings";

export const PRESETS = ["hands-on", "review", "autopilot"] as const;
export type Preset = (typeof PRESETS)[number];
/** Custom: a dial differs from the preset it is based on. */
export type Shown = Preset | "custom";

export const PRESET_NAMES: Record<Shown, string> = {
  "hands-on": "Hands-on",
  review: "Review",
  autopilot: "Autopilot",
  custom: "Custom",
};

/** A skill of the project that says otherwise than the profile (docs/design/31). */
export interface Conflict {
  dial: string;
  skill: string;
  /** The skill's, from the project's folder. */
  file: string;
  /** What it says, in its own words. */
  line: string;
  /** You said that the profile holds here. */
  profile_wins: boolean;
}

export interface Profile {
  preset: Shown;
  basedOn: Preset;
  /** Whether something was chosen at this very level: else the level before it holds. */
  own: boolean;
  /** Each dial's value, and where it comes from (`overnight`: overnight mode holds it;
   *  `skill`: the one named does). */
  dials: Record<string, { value: unknown; source: string; skill?: string }>;
  /** The branches cuadrilla may merge into. */
  branches: string[];
  /** Whether a lead with Diagrams on draws its plan: always, large or never; null: an older service. */
  planDiagrams: string | null;
  conflicts: Conflict[];
}

/** Whose profile: the owner's defaults (neither), a project's, or a chat's. */
export interface Level {
  project?: string;
  chat?: string;
  /** Only to read: the profile of a chat not started yet, on this preset. */
  preset?: Preset;
}

export interface Changes {
  /** null: the level before it holds again. */
  preset?: Preset | null;
  dials?: Record<string, unknown>;
  merge_branches?: string[];
  plan_diagrams?: string;
  /** Whether the project's profile wins over what the skill at `file` says on the dial. */
  profile_wins?: { dial: string; file: string; on: boolean };
}

const isPreset = (value: unknown): value is Preset => PRESETS.includes(value as Preset);

export function asProfile(raw: unknown): Profile | null {
  const body = raw as {
    preset?: unknown;
    based_on?: unknown;
    dials?: unknown;
    merge_branches?: { value?: unknown };
    plan_diagrams?: { value?: unknown };
    conflicts?: unknown;
    own?: { preset?: unknown; dials?: object } | null;
  } | null;
  if (typeof body !== "object" || body === null) return null;
  if (!isPreset(body.based_on) || !(isPreset(body.preset) || body.preset === "custom")) return null;
  if (typeof body.dials !== "object" || body.dials === null) return null;
  const branches = body.merge_branches?.value;
  const drawn = body.plan_diagrams?.value;
  return {
    preset: body.preset,
    basedOn: body.based_on,
    own: body.own?.preset != null || Object.keys(body.own?.dials ?? {}).length > 0,
    dials: body.dials as Profile["dials"],
    branches: Array.isArray(branches) ? (branches as string[]) : [],
    planDiagrams: typeof drawn === "string" ? drawn : null,
    conflicts: Array.isArray(body.conflicts) ? (body.conflicts as Conflict[]) : [],
  };
}

const listeners = new Set<() => void>();

const pathOf = ({ project, chat, preset }: Level) => {
  const query = new URLSearchParams({
    ...(project !== undefined && { project }),
    ...(chat !== undefined && { chat }),
    ...(preset !== undefined && { preset }),
  }).toString();
  return `/api/automation${query === "" ? "" : `?${query}`}`;
};

/** The change as it will read once the service has it; its preset is the service's to say. */
const withChanges = (
  profile: Profile,
  { preset, dials, merge_branches, plan_diagrams, profile_wins }: Changes,
): Profile => ({
  ...profile,
  ...(preset && { preset, basedOn: preset }),
  dials: {
    ...profile.dials,
    ...Object.fromEntries(
      Object.entries(dials ?? {}).map(([name, value]) => [
        name,
        { value, source: profile.dials[name]?.source ?? "" },
      ]),
    ),
  },
  branches: merge_branches ?? profile.branches,
  planDiagrams: plan_diagrams ?? profile.planDiagrams,
  conflicts: profile.conflicts.map((each) =>
    each.dial === profile_wins?.dial && each.file === profile_wins.file
      ? { ...each, profile_wins: profile_wins.on }
      : each,
  ),
});

/** The profile at a level; null until it is read, for no level, and from an older service.
 *  It is read again with each of the service's `starts` (useLiveState). */
export function useProfile(
  level: Level | null,
  starts: number,
): {
  profile: Profile | null;
  /** Why it could not be read or changed. */
  error: string | null;
  change(changes: Changes): Promise<void>;
} {
  const path = level === null ? null : pathOf(level);
  const [kept, setKept] = useState<{ path: string; profile: Profile | null } | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  /** The last read or change: an answer to one before it is out of date. */
  const latest = useRef(0);

  const read = useCallback(async () => {
    if (path === null) return;
    const ticket = ++latest.current;
    try {
      const profile = asProfile(await window.openfleet.agentd.call("GET", path));
      if (ticket !== latest.current) return;
      setKept({ path, profile });
      setUnread(null);
    } catch (failure) {
      if (ticket === latest.current) setUnread(problem(failure));
    }
  }, [path]);

  useEffect(() => {
    setRefused(null);
    const again = () => void read();
    again();
    listeners.add(again);
    window.addEventListener("focus", again);
    return () => {
      latest.current += 1;
      listeners.delete(again);
      window.removeEventListener("focus", again);
    };
  }, [read, starts]);

  async function change(changes: Changes) {
    latest.current += 1;
    setRefused(null);
    setKept((now) =>
      now === null || now.profile === null
        ? now
        : { ...now, profile: withChanges(now.profile, changes) },
    );
    try {
      await window.openfleet.agentd.call("POST", "/api/automation", { ...level, ...changes });
    } catch (failure) {
      setRefused(problem(failure));
    }
    for (const listener of listeners) listener();
  }

  return {
    profile: kept !== null && kept.path === path ? kept.profile : null,
    error: refused ?? unread,
    change,
  };
}

/** The Profile row of a chat's settings. `project`: what the chat has unless it picks another,
 *  which `pick` gets as null. */
export function profileChoice(
  project: Profile,
  shown: Shown,
  pick: (preset: Preset | null) => void,
): Choice {
  const offered: readonly Shown[] = project.preset === "custom" ? ["custom", ...PRESETS] : PRESETS;
  return {
    label: "Profile",
    value: PRESET_NAMES[shown],
    note: "this chat only",
    groups: [
      {
        title: "Profiles",
        options: offered.map((each) => ({
          key: each,
          text: PRESET_NAMES[each],
          chosen: each === shown,
          pick: () => pick(each === project.preset || each === "custom" ? null : each),
        })),
      },
    ],
  };
}
