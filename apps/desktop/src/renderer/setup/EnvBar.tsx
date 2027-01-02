// The env file that was picked for a chat, and one of yours that changed since (docs/design/69): a line
// in the conversation, with the one thing you can do about it.

import { useState } from "react";

import { problem } from "../chats/api";
import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import type { ChatEnv } from "./envFiles";

type Use = (repo: string, mode: "mine" | "own") => Promise<void>;

/** Why Git keeps a file out of a copy, as agentd says it (env_files._way_in). */
const NOT_IGNORED = "Git doesn't ignore it there";

/** Yours, when you chose it, is what a chat has anyway: nothing to say. */
export const isPicked = (env: ChatEnv): boolean =>
  env.by === "lead" || (env.by === "owner" && env.mode === "own");
/** Nothing it was to get could be placed. */
export const gotNone = (env: ChatEnv): boolean =>
  env.files.length === 0 && Object.keys(env.left).length > 0;
export const hasNews = (env: ChatEnv): boolean => env.outdated.length > 0 || refused(env).length > 0;

const refused = (env: ChatEnv): string[] =>
  Object.keys(env.left).filter((path) => env.left[path] === NOT_IGNORED);

export function PickedEnv({ env, onUse }: { env: ChatEnv; onUse: Use }) {
  const own = env.mode === "own";
  const none = gotNone(env);
  return (
    <Line
      label={`Env file of ${env.name}`}
      button={own ? "Use mine instead" : env.own ? "Give it its own" : null}
      act={() => onUse(env.repo, own ? "mine" : "own")}
    >
      <strong>
        {env.name} has {none ? "no" : own ? "its own" : "your"} env file.
      </strong>{" "}
      {env.by === "owner" ? "You chose this." : env.why}
    </Line>
  );
}

export function EnvNews({ env, onUse }: { env: ChatEnv; onUse: Use }) {
  const kept = refused(env);
  const isNew = (path: string) => !env.files.includes(path);
  const fresh = env.outdated.filter(isNew);
  const changed = env.outdated.filter((path) => !isNew(path));
  return (
    <>
      {env.outdated.length > 0 && (
        <Line
          label={`Your env file in ${env.name} changed`}
          button={env.outdated.length > 1 ? "Use the new ones" : "Use the new one"}
          act={() => onUse(env.repo, "mine")}
        >
          {changed.length > 0 && (
            <>
              <strong>
                Your {changed.join(" and ")} in {env.name} changed.
              </strong>{" "}
              This chat still has the old one{changed.length > 1 ? "s" : ""}.{" "}
            </>
          )}
          {fresh.length > 0 && (
            <>
              <strong>
                Your {fresh.join(" and ")} in {env.name} {fresh.length > 1 ? "are" : "is"} new.
              </strong>{" "}
              This chat doesn’t have {fresh.length > 1 ? "them" : "it"}.{" "}
            </>
          )}
          {/* All of them are copied again, not only the one that changed. */}
          {env.edited.length > 0 && `An agent changed ${env.edited.join(" and ")} here, and yours replaces that.`}
        </Line>
      )}
      {kept.length > 0 && (
        <Line label={`Left out of ${env.name}`} button={null} act={async () => {}}>
          <strong>
            {kept.join(" and ")} {kept.length > 1 ? "aren’t" : "isn’t"} in this chat’s copy of {env.name}.
          </strong>{" "}
          Git doesn’t ignore {kept.length > 1 ? "them" : "it"} there, so {kept.length > 1 ? "they" : "it"}{" "}
          could be committed.
        </Line>
      )}
    </>
  );
}

function Line({
  label,
  button,
  act,
  children,
}: {
  label: string;
  button: string | null;
  act(): Promise<void>;
  children: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setBusy(true);
    setError(null);
    try {
      await act();
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="env-bar" aria-label={label}>
      <Icon name="secret" size="sm" />
      <p>
        {children}
        {error !== null && (
          <span className="error" role="alert">
            {error}
          </span>
        )}
      </p>
      {button !== null && (
        <Button disabled={busy} onClick={() => void run()}>
          {button}
        </Button>
      )}
    </section>
  );
}
