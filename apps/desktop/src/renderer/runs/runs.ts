// The commands a project runs to be tried (ADR 0029), as the service keeps them
// (`/api/projects/<name>/run-commands`): the ones you confirmed or, until then, those found in its
// files. Every screen that shows them reads them again when they were changed in this window, and
// when the window gets the focus: another may have changed them, or the files.

import { useCallback, useEffect, useRef, useState } from "react";

import { problem } from "../chats/api";

export interface RunCommand {
  /** The repository it runs in, in a folder of several; "" for the folder itself. */
  repo: string;
  /** Its own in the project. */
  name: string;
  /** A line for the shell, where $PORT is the port it gets. */
  command: string;
  /** The port it asks for; null for one of the chat's. */
  port: number | null;
}

export interface RunCommands {
  confirmed: boolean;
  commands: RunCommand[];
  /** All that was found in the project's files. */
  detected: RunCommand[];
  /** Where one can run: "" for the folder, and its repositories when it holds several. */
  repos: string[];
}

function asRunCommands(raw: unknown): RunCommands | null {
  const body = raw as Partial<RunCommands> | null;
  if (typeof body !== "object" || body === null || !Array.isArray(body.commands)) return null;
  return {
    confirmed: body.confirmed === true,
    commands: body.commands,
    detected: Array.isArray(body.detected) ? body.detected : [],
    repos: Array.isArray(body.repos) ? body.repos : [""],
  };
}

const listeners = new Set<() => void>();
const pathOf = (project: string) => `/api/projects/${encodeURIComponent(project)}/run-commands`;

/** Keep these as the project's commands; null: find them again. Throws the service's refusal. */
export async function confirmRuns(project: string, commands: RunCommand[] | null): Promise<void> {
  await window.openfleet.agentd.call("POST", pathOf(project), { commands });
  for (const listener of listeners) listener();
}

/** The project's commands; null until they are read, and from an older service. They are read
 *  again with each of the service's `starts` (useLiveState). */
export function useRunCommands(
  project: string,
  starts: number,
): { runs: RunCommands | null; error: string | null } {
  const [runs, setRuns] = useState<RunCommands | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The last read: an answer to one before it is out of date. */
  const latest = useRef(0);

  const read = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const next = asRunCommands(await window.openfleet.agentd.call("GET", pathOf(project)));
      if (ticket !== latest.current) return;
      setRuns(next);
      setError(null);
    } catch (failure) {
      if (ticket === latest.current) setError(problem(failure));
    }
  }, [project]);

  useEffect(() => {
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

  return { runs, error };
}
