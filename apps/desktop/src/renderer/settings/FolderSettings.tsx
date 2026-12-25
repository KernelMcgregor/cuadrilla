// Settings > Agents and models: the program the window's folder's chats run on, and their
// model and effort on it (ADR 0014). The New chat composer starts from these. Only programs
// installed and signed in are offered. The program is the project's default provider; the model
// and effort are the project's `lead` settings for that program, over yours.

import { useEffect, useState } from "react";

import { problem } from "../chats/api";
import {
  folderOwn,
  folderProgram,
  modelLabel,
  offered,
  programLabel,
  withFolderSetup,
  yourSetup,
  type Setup,
} from "../chats/models";
import { Setting } from "../design/AppearanceSettings";
import { Select } from "../design/Select";
import { useLiveState } from "../tasks/useLiveState";

/** A change sent and not yet in the live state, shown meanwhile. */
interface Pending {
  program: string;
  setup?: Setup;
}

const same = (a: Setup, b: Setup) => a.model === b.model && a.effort === b.effort;

export function FolderSettings() {
  const { state, running } = useLiveState();
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const project = state?.projects[0];
  const name = project?.name;
  const programs = offered(state);
  const stored = folderProgram(state, project);
  const program = pending?.program ?? stored;
  const own = name === undefined ? { model: "", effort: "" } : folderOwn(state, name, program);
  const setup = pending?.setup ?? own;

  // Once the live state has the change, it shows it.
  const arrived =
    pending !== null &&
    stored === pending.program &&
    (pending.setup === undefined || same(own, pending.setup));
  useEffect(() => {
    if (arrived) setPending(null);
  }, [arrived]);

  if (state === null) return null;
  if (name === undefined) {
    return <p className="placeholder">Open a folder to set what its chats run on.</p>;
  }
  if (programs.length === 0) {
    return <p className="placeholder">No program is installed and signed in yet.</p>;
  }
  const folder = name;
  const provider = programs.find((each) => each.name === program);
  const yours = yourSetup(state, program);

  async function save(next: Pending, request: () => Promise<unknown>) {
    setError(null);
    setPending(next);
    try {
      await request();
    } catch (failure) {
      setPending(null);
      setError(problem(failure));
    }
  }

  const pickProgram = (next: string) =>
    save({ program: next }, () =>
      window.openfleet.agentd.call(
        "POST",
        `/api/projects/${encodeURIComponent(folder)}/provider`,
        { provider: next },
      ),
    );

  const pickSetup = (next: Setup) =>
    save({ program, setup: next }, () =>
      window.openfleet.agentd.call(
        "POST",
        "/api/settings",
        withFolderSetup(state, folder, program, next),
      ),
    );

  // A stored model the program does not list (yet) stays choosable.
  const models = provider?.models ?? [];
  const listed = setup.model === "" || models.some((each) => each.value === setup.model);
  const fallback = (value: string, shown: string) =>
    value === "" ? "the program's own" : `yours: ${shown}`;

  return (
    <div>
      <Setting title="Program" about={`What new chats in ${folder} run on`}>
        <Select
          aria-label="Program"
          value={program}
          disabled={!running}
          onChange={(event) => void pickProgram(event.target.value)}
        >
          {programs.map((each) => (
            <option key={each.name} value={each.name}>
              {programLabel(each, each.name)}
            </option>
          ))}
        </Select>
      </Setting>
      <Setting title="Model" about="For this folder's chats on this program">
        <Select
          aria-label="Model"
          value={setup.model}
          disabled={!running}
          onChange={(event) => void pickSetup({ ...setup, model: event.target.value })}
        >
          <option value="">
            Default ({fallback(yours.model, modelLabel(provider, yours.model))})
          </option>
          {!listed && <option value={setup.model}>{setup.model}</option>}
          {models.map((each) => (
            <option key={each.value} value={each.value}>
              {each.label}
            </option>
          ))}
        </Select>
      </Setting>
      {(provider?.efforts.length ?? 0) > 0 && (
        <Setting title="Effort" about="How hard the model thinks">
          <Select
            aria-label="Effort"
            value={setup.effort}
            disabled={!running}
            onChange={(event) => void pickSetup({ ...setup, effort: event.target.value })}
          >
            <option value="">Default ({fallback(yours.effort, yours.effort)})</option>
            {provider?.efforts.map((each) => (
              <option key={each} value={each}>
                {each}
              </option>
            ))}
          </Select>
        </Setting>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
