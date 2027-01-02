// Settings > Capabilities (docs/design/60): what your agents can do besides reading and writing
// code, for every project. Turning Diagrams on installs what it needs (`/api/diagrams`,
// core/diagrams.py in services/agentd): the service answers at once, so the page reads it again
// until that is done.

import { useCallback, useEffect, useRef, useState } from "react";

import { useProfile } from "../automation/automation";
import { problem } from "../chats/api";
import { Icon } from "../design/Icon";
import { Segmented } from "../design/Segmented";
import { Switch } from "../design/Switch";
import { and } from "../skills/inventory";
import { useLiveState } from "../tasks/useLiveState";

interface Diagrams {
  /** For every project. */
  on: boolean;
  installed: boolean;
  installing: boolean;
  /** Why the last install failed. */
  error: string | null;
  /** The programs it works with that can run here. */
  works_with: string[];
  needs: string;
  node: {
    /** null: there is none, or it didn't say. */
    version: string | null;
    /** null: it will do. */
    problem: string | null;
  };
}

const AGAIN_MS = 1000;
/** Of the profile that holds for every project unless one has its own (`/api/automation`). */
const DEFAULTS = {};
const PLAN_DIAGRAMS = [
  ["always", "Every time"],
  ["large", "Large tasks"],
  ["never", "Never"],
] as const;

const asDiagrams = (raw: unknown): Diagrams => {
  const body = raw as Diagrams | null;
  if (!Array.isArray(body?.works_with) || typeof body.node !== "object" || body.node === null)
    throw new Error("The service sent nothing about Diagrams");
  return body;
};

function useDiagrams(starts: number) {
  const [diagrams, setDiagrams] = useState<Diagrams | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Only the last call's reply counts. */
  const latest = useRef(0);
  const ask = useCallback(async (on?: boolean) => {
    const ticket = ++latest.current;
    const { call } = window.openfleet.agentd;
    try {
      const said = asDiagrams(
        await (on === undefined
          ? call("GET", "/api/diagrams")
          : call("POST", "/api/diagrams", { on })),
      );
      if (ticket !== latest.current) return;
      setDiagrams(said);
      setError(null);
    } catch (failure) {
      if (ticket === latest.current) setError(problem(failure));
    }
  }, []);
  useEffect(() => {
    void ask();
    // You may have installed Node meanwhile.
    const again = () => void ask();
    window.addEventListener("focus", again);
    return () => {
      window.removeEventListener("focus", again);
      latest.current++;
    };
  }, [ask, starts]);
  const installing = diagrams?.installing === true;
  useEffect(() => {
    if (!installing) return;
    const timer = setInterval(() => void ask(), AGAIN_MS);
    return () => clearInterval(timer);
  }, [ask, installing]);
  return { diagrams, error, ask };
}

/** "22.11" of "22.11.0". */
const short = (version: string) => version.split(".").slice(0, 2).join(".");

export function CapabilitySettings() {
  const { running, starts } = useLiveState();
  const { diagrams, error, ask } = useDiagrams(starts);
  const { profile, error: unset, change } = useProfile(DEFAULTS, starts);
  const [switching, setSwitching] = useState(false);
  if (diagrams === null) {
    return error === null ? (
      <p className="placeholder">Loading the capabilities…</p>
    ) : (
      <p className="error" role="alert">
        {error}
      </p>
    );
  }
  const { on, installed, installing, node } = diagrams;
  const failed = error ?? diagrams.error ?? unset;

  async function turn(on: boolean) {
    setSwitching(true);
    await ask(on);
    setSwitching(false);
  }

  return (
    <div className="capabilities">
      <p>
        Extra abilities for your agents. Off until you turn them on; turning one off removes what it
        installed.
      </p>
      <section aria-labelledby="capability-diagrams">
        <header>
          <span className="capability-icon">
            <Icon name="map" />
          </span>
          <div>
            <h3 id="capability-diagrams">Diagrams</h3>
            <p>Interactive diagrams of plans, changes and the project</p>
          </div>
          <span className="capability-state" role={installing ? "status" : undefined}>
            {installing ? "Installing…" : !on ? "Off" : installed ? "Installed" : "Not installed"}
          </span>
          <Switch
            label="Diagrams"
            on={on || installing}
            // With no Node to draw with, it can still be turned off.
            disabled={!running || switching || installing || (!on && node.problem !== null)}
            onChange={(on) => void turn(on)}
          />
        </header>
        <p>
          Agents draw validated, interactive diagrams: the plan before work, what changed after, and
          the project map across every repo.
        </p>
        {failed !== null && (
          <p className="error" role="alert">
            {failed}
          </p>
        )}
        <dl>
          <dt>Works with</dt>
          <dd>{and(diagrams.works_with)}</dd>
          <dt>Needs</dt>
          <dd>
            {node.problem === null ? "Node on the PATH" : diagrams.needs} ·{" "}
            <span data-found={node.problem === null}>
              {node.version === null ? "not found" : `found ${short(node.version)}`}
            </span>
          </dd>
          {profile !== null && profile.planDiagrams !== null && (
            <>
              <dt>Plan diagrams</dt>
              <dd>
                <Segmented<string>
                  label="Plan diagrams"
                  options={PLAN_DIAGRAMS}
                  value={profile.planDiagrams}
                  disabled={!running}
                  onChange={(plan_diagrams) => void change({ plan_diagrams })}
                />
              </dd>
            </>
          )}
        </dl>
      </section>
    </div>
  );
}
