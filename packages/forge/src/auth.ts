// Tokens come from the user's own CLI sign-ins (ADR 0003). A token is returned to the adapter
// and nowhere else: not into errors, logs or agent prompts. Errors never carry the CLI's output,
// since a failing CLI may still print a token.

import { execFile } from "node:child_process";

import type { ForgeKind } from "./types.js";

/** `code` is null when the command could not be started (not installed). */
export type CommandRunner = (
  command: string,
  args: string[],
) => Promise<{ code: number | null; stdout: string; stderr: string }>;

export class ForgeAuthError extends Error {
  override readonly name = "ForgeAuthError";
}

const CLIS: Record<ForgeKind, { cli: string; host: string; args: (host: string) => string[] }> = {
  github: { cli: "gh", host: "github.com", args: (host) => ["auth", "token", "--hostname", host] },
  gitlab: { cli: "glab", host: "gitlab.com", args: (host) => ["config", "get", "token", "--host", host] },
};

export async function tokenFromCli(
  forge: ForgeKind,
  options: { hostname?: string; run?: CommandRunner } = {},
): Promise<string> {
  const { cli, host: defaultHost, args } = CLIS[forge];
  const host = options.hostname ?? defaultHost;
  const run = options.run ?? runCommand;
  const signIn = `Sign in with \`${cli} auth login --hostname ${host}\`.`;

  const result = await run(cli, args(host));
  if (result.code === null) {
    throw new ForgeAuthError(`${cli} is not installed. Install it, then: ${signIn}`);
  }
  const token = result.stdout.trim();
  if (result.code !== 0 || token === "") {
    throw new ForgeAuthError(`No ${forge} token for ${host} from ${cli}. ${signIn}`);
  }
  return token;
}

function runCommand(command: string, args: string[]): ReturnType<CommandRunner> {
  return new Promise((resolve) => {
    execFile(command, args, { encoding: "utf8", timeout: 15_000 }, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ code: 0, stdout, stderr });
      } else if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        resolve({ code: null, stdout: "", stderr: "" });
      } else {
        resolve({ code: typeof error.code === "number" ? error.code : 1, stdout, stderr });
      }
    });
  });
}
