// The PATH of the user's login shell, for an app started from the Dock or Finder. macOS starts
// such an app with launchd's short PATH (/usr/bin:/bin:/usr/sbin:/sbin), so `gh`, `glab`, `uv`,
// `claude` and the other programs Homebrew or an installer put elsewhere are not found, by the
// app or by the service and terminals it starts. At start the app asks the login shell for its
// PATH once and puts it first; Homebrew's folders come last, for a shell that gives nothing.

import { execFile } from "node:child_process";

/** Where Homebrew and the usual installers put programs. */
export const EXTRA_DIRS = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"];

const MARK = "__CUADRILLA_PATH__";
/** A slow shell setup must not hold the window back for long. */
const TIMEOUT_MS = 5_000;

export type RunShell = (shell: string, args: string[]) => Promise<string>;

const runShell: RunShell = (shell, args) =>
  new Promise((resolve, reject) => {
    execFile(
      shell,
      args,
      { timeout: TIMEOUT_MS, encoding: "utf8", env: { ...process.env, TERM: "dumb" } },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

/** The folders of the login shell's PATH, or none when it can't be asked. The markers keep
 *  out what the shell's start files print. */
export async function loginShellPath(
  env: Record<string, string | undefined>,
  platform: string,
  run: RunShell = runShell,
): Promise<string[]> {
  if (platform === "win32") return [];
  const shell = env.SHELL || "/bin/zsh";
  try {
    const out = await run(shell, ["-ilc", `printf '${MARK}%s${MARK}' "$PATH"`]);
    const found = out.split(MARK);
    return found.length >= 3 ? (found[1] ?? "").split(":").filter((dir) => dir !== "") : [];
  } catch {
    return [];
  }
}

/** The shell's folders, then the app's own PATH, then EXTRA_DIRS, then the app's bundled
 *  programs (`bundled`), each once: a program the user installed wins over the bundled one. */
export function mergedPath(
  shellDirs: string[],
  current: string,
  platform: string,
  bundled: string[] = [],
): string {
  if (platform === "win32") return current;
  const own = current.split(":").filter((dir) => dir !== "");
  return [...new Set([...shellDirs, ...own, ...EXTRA_DIRS, ...bundled])].join(":");
}

/** Sets process.env.PATH so that what the app starts finds the user's programs, and else the
 *  ones in `bundled`. */
export async function useLoginShellPath(bundled: string[] = []): Promise<void> {
  const dirs = await loginShellPath(process.env, process.platform);
  process.env.PATH = mergedPath(dirs, process.env.PATH ?? "", process.platform, bundled);
}
