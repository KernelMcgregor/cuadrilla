// A host's problem, with **Sign in to GitHub** (or GitLab) when the problem is a missing or
// refused sign-in (#595). The sign-in runs the CLI's device-code flow in the main process
// (src/main/forgeSignIn.ts): the window shows the one-time code and opens the host's page for
// it, so no Terminal is needed. Issues, Source control and the Pull request tab use it.

import { useEffect, useRef, useState } from "react";

import type { DeviceCode, SignInTarget } from "../../main/forgeSignIn";
import { Button } from "../design/Button";

const NAMES = { github: "GitHub", gitlab: "GitLab" } as const;
const DEFAULT_HOSTS = { github: "github.com", gitlab: "gitlab.com" } as const;

/** The host a problem asks the user to sign in to, read from the command it names: the
 *  messages of tokenFromCli (packages/forge/src/auth.ts) and of a refused GitHub token. A CLI
 *  that isn't installed can't sign in, so its message offers nothing. */
export function signInTarget(message: string): SignInTarget | null {
  if (/ is not installed\b/.test(message)) return null;
  const found = /`(gh|glab) auth login(?: --hostname ([A-Za-z0-9.-]+))?`/.exec(message);
  if (found === null) return null;
  const forge = found[1] === "gh" ? "github" : "gitlab";
  return { forge, host: found[2] ?? DEFAULT_HOSTS[forge] };
}

type Step =
  | { kind: "idle" }
  | { kind: "waiting"; code: DeviceCode | null }
  | { kind: "failed"; error: string };

export function ForgeProblem({
  message,
  className,
  onSignedIn,
}: {
  message: string;
  className: string;
  /** Read again: the sign-in is done. */
  onSignedIn: () => void;
}) {
  const target = signInTarget(message);
  const [step, setStep] = useState<Step>({ kind: "idle" });
  // The sign-in under way, if any: a cancelled one, or one whose panel closed, says nothing more.
  const attempt = useRef(0);
  const running = useRef(false);
  useEffect(
    () => () => {
      attempt.current += 1;
      if (running.current) void window.openfleet.forge.cancel().catch(() => {});
    },
    [],
  );

  if (target === null) return <p className={className}>{message}</p>;
  const name = NAMES[target.forge];

  const signIn = () => {
    const mine = ++attempt.current;
    const current = () => attempt.current === mine;
    running.current = true;
    setStep({ kind: "waiting", code: null });
    window.openfleet.forge
      .signIn(target, (code) => current() && setStep({ kind: "waiting", code }))
      .then(
        (result) => result,
        () => ({ ok: false as const, error: `Signing in to ${name} failed.` }),
      )
      .then((result) => {
        if (!current()) return;
        running.current = false;
        if (result.ok) {
          setStep({ kind: "idle" });
          onSignedIn();
        } else {
          setStep({ kind: "failed", error: result.error });
        }
      });
  };
  const cancel = () => {
    attempt.current += 1;
    running.current = false;
    void window.openfleet.forge.cancel().catch(() => {});
    setStep({ kind: "idle" });
  };

  return (
    <div className="forge-sign-in">
      <p className={className}>{step.kind === "failed" ? step.error : message}</p>
      {step.kind === "waiting" ? (
        <div className="forge-sign-in-step" role="status">
          {step.code === null ? (
            <p>Starting the sign-in…</p>
          ) : (
            <>
              <p>
                Enter this code on {name}: <code className="forge-sign-in-code">{step.code.code}</code>
              </p>
              <Button
                variant="primary"
                onClick={() => void window.openfleet.forge.openPage().catch(() => {})}
              >
                Open {name}
              </Button>
            </>
          )}
          <Button variant="ghost" onClick={cancel}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button variant="primary" onClick={signIn}>
          Sign in to {name}
        </Button>
      )}
    </div>
  );
}
