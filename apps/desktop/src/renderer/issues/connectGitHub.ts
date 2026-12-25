// GitHub's issues come with a repository on GitHub: connecting turns GitHub on for the folder and
// looks for one again. The sidebar and the empty view both offer it.

import { useState } from "react";

import { problem } from "../chats/api";

export function useConnectGitHub(): { error: string | null; connect(): void } {
  const [error, setError] = useState<string | null>(null);

  async function look() {
    setError(null);
    try {
      const { issues } = window.openfleet;
      const settings = await issues.settings();
      if (!settings.github.on) {
        await issues.saveSettings({ ...settings, github: { ...settings.github, on: true } });
      }
      await issues.refresh();
      // One found takes this row's place, and one that can't be read says why by itself.
      const { sources, problems } = await issues.state();
      if (problems.github === null && !sources.some(({ source }) => source === "github")) {
        setError("This folder has no repository on GitHub.");
      }
    } catch (failure) {
      setError(problem(failure));
    }
  }

  return { error, connect: () => void look() };
}
