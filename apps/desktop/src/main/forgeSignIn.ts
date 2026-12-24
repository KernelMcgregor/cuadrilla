// Signing in to GitHub or GitLab from inside the app, with no Terminal (#595). The app runs the
// CLI's device-code sign-in headless (`gh auth login --web`, `glab auth login --device`), reads
// the one-time code and the page to type it into from what the CLI prints, and shows both; the
// CLI keeps the token in its own store, as a sign-in from a terminal does, and tokenFromCli reads
// it from there (ADR 0003). Nothing the CLI prints reaches the page but the code and the URL.

import { spawn } from "node:child_process";

import type { ForgeKind } from "@openfleet/forge";

export interface SignInTarget {
  forge: ForgeKind;
  host: string;
}

export interface DeviceCode {
  code: string;
  url: string;
}

export type SignInResult = { ok: true } | { ok: false; error: string };

/** A running CLI: what it prints (stdout and stderr together), its exit (null: it never
 *  started), and a way to stop it. */
export interface SignInProcess {
  onOutput(callback: (text: string) => void): void;
  onExit(callback: (code: number | null) => void): void;
  kill(): void;
}

export type StartProcess = (command: string, args: string[]) => SignInProcess;

/** A device code lives 15 minutes on both hosts: a sign-in still waiting after that is over. */
export const SIGN_IN_TIMEOUT_MS = 15 * 60_000;

const NAMES: Record<ForgeKind, string> = { github: "GitHub", gitlab: "GitLab" };
// A hostname, never an option or anything a shell or the CLI would read otherwise.
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i;

export function isSignInTarget(value: unknown): value is SignInTarget {
  if (typeof value !== "object" || value === null) return false;
  const { forge, host } = value as Record<string, unknown>;
  return (forge === "github" || forge === "gitlab") && typeof host === "string" && HOST.test(host);
}

/** The CLI and its arguments: the device-code flow, and no question asked on the way. gh's
 *  Git protocol is left unset, so that signing in doesn't change the user's Git setup. */
export function signInCommand({ forge, host }: SignInTarget): { command: string; args: string[] } {
  return forge === "github"
    ? { command: "gh", args: ["auth", "login", "--web", "--hostname", host] }
    : {
        command: "glab",
        args: ["auth", "login", "--device", "--hostname", host, "--git-protocol", "https"],
      };
}

/** The one-time code and the page for it, once the CLI has printed both. gh prints "One-time
 *  code (ABCD-1234) copied to clipboard" (older ones "First copy your one-time code: ABCD-1234"),
 *  glab "First copy your one-time code: ABCD1234"; the page must be on the host signed in to. */
export function deviceCode(output: string, host: string): DeviceCode | null {
  const code = /one-time code(?: \(|: )([A-Z0-9]+(?:-[A-Z0-9]+)*)/i.exec(output)?.[1];
  const url = /https:\/\/[^\s"'<>]+/.exec(output)?.[0];
  if (code === undefined || url === undefined || !URL.canParse(url)) return null;
  return new URL(url).hostname === host ? { code, url } : null;
}

/** One sign-in at a time, for the whole app: a second asks the first to stop. */
export class SignIns {
  private running: { child: SignInProcess; url: string | null } | null = null;

  constructor(
    private readonly start: StartProcess = startProcess,
    private readonly later: (ms: number, work: () => void) => () => void = (ms, work) => {
      const timer = setTimeout(work, ms);
      return () => clearTimeout(timer);
    },
  ) {}

  /** Runs the sign-in to its end; `onCode` hears the code and the page as soon as they show. */
  signIn(target: SignInTarget, onCode: (code: DeviceCode) => void): Promise<SignInResult> {
    this.cancel();
    const name = NAMES[target.forge];
    const { command, args } = signInCommand(target);
    return new Promise((resolve) => {
      const child = this.start(command, args);
      const mine = { child, url: null as string | null };
      this.running = mine;
      let output = "";
      let told = false;
      const stopTimer = this.later(SIGN_IN_TIMEOUT_MS, () => child.kill());
      child.onOutput((text) => {
        if (told) return;
        output += text;
        const found = deviceCode(output, target.host);
        if (found === null) return;
        told = true;
        mine.url = found.url;
        onCode(found);
      });
      child.onExit((code) => {
        stopTimer();
        if (this.running === mine) this.running = null;
        if (code === 0) return resolve({ ok: true });
        resolve({
          ok: false,
          error:
            code === null
              ? `${command} couldn't be started, so signing in to ${name} isn't possible here.`
              : `Signing in to ${name} didn't finish. Try again, or run \`${command} auth login\` in a terminal.`,
        });
      });
    });
  }

  /** The page of the sign-in under way, for the user's browser; null before the code shows. */
  page(): string | null {
    return this.running?.url ?? null;
  }

  cancel(): void {
    this.running?.child.kill();
    this.running = null;
  }
}

function startProcess(command: string, args: string[]): SignInProcess {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
  const exits: ((code: number | null) => void)[] = [];
  let exited = false;
  const exit = (code: number | null) => {
    if (exited) return;
    exited = true;
    for (const callback of exits) callback(code);
  };
  child.on("error", () => exit(null));
  child.on("close", (code) => exit(code ?? 1));
  return {
    onOutput(callback) {
      child.stdout?.setEncoding("utf8").on("data", callback);
      child.stderr?.setEncoding("utf8").on("data", callback);
    },
    onExit(callback) {
      exits.push(callback);
    },
    kill() {
      if (!exited) child.kill();
    },
  };
}
