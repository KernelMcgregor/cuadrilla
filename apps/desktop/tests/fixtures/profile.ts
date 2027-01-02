// An automation profile as `/api/automation` sends it, cut to what the app reads.

import type { Conflict as Shown, Profile } from "../../src/renderer/automation/automation";

type Conflict = Shown & { value: unknown };

const PRESETS = {
  "hands-on": {
    permissions: "edit",
    plan_first: "always",
    preview_autostart: true,
    commit: "you",
    push: "pr",
    pull_request: "you",
    merge: "never",
    done_means: ["owner"],
    tries: 1,
  },
  review: {
    permissions: "safe_commands",
    plan_first: "large",
    preview_autostart: false,
    commit: "step",
    push: "pr",
    pull_request: "draft",
    merge: "never",
    done_means: ["tests", "lint", "review"],
    tries: 3,
  },
  autopilot: {
    permissions: "all_but_denied",
    plan_first: "no",
    preview_autostart: false,
    commit: "step",
    push: "commit",
    pull_request: "ready",
    merge: "listed",
    done_means: ["tests", "lint", "build", "review"],
    tries: 5,
  },
};

export function profile(
  basedOn: keyof typeof PRESETS,
  changed: Record<string, unknown> = {},
  {
    branches = [],
    overnight = false,
    conflicts = [],
    own = true,
  }: { branches?: string[]; overnight?: boolean; conflicts?: Conflict[]; own?: boolean } = {},
) {
  const dials: Profile["dials"] = Object.fromEntries(
    Object.entries({ ...PRESETS[basedOn], ...changed }).map(([name, value]) => [
      name,
      { value, source: name in changed ? "project" : "preset" },
    ]),
  );
  if (overnight) dials.plan_first = { value: "no", source: "overnight" };
  for (const { dial, value, skill, profile_wins } of conflicts) {
    if (!profile_wins) dials[dial] = { value, source: "skill", skill };
  }
  return {
    preset: Object.keys(changed).length > 0 ? "custom" : basedOn,
    based_on: basedOn,
    dials,
    merge_branches: { value: branches, source: "project" },
    plan_diagrams: { value: "large", source: "defaults" },
    conflicts,
    own: { preset: own ? basedOn : null, dials: own ? changed : {}, merge_branches: null },
  };
}
