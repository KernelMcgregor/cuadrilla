// The browser is an add-on: the IDE shows the Preview panel only for a repo that runs an app,
// one whose worktree has a `.claude/launch.json`, or while a preview tab is open (one an agent
// opened with its browser tools, say).

import type { PreviewTab } from "../../main/previews";
import type { LiveState } from "../tasks/state";

export function previewShown(state: LiveState | null, tabs: readonly PreviewTab[]): boolean {
  if (tabs.length > 0) return true;
  return (state?.projects ?? []).some((project) =>
    project.agents.some((agent) => agent.launch_config === true),
  );
}
