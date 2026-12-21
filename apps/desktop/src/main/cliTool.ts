// "Install Command Line Tool…" (#83): link /usr/local/bin/openfleet to the `openfleet` command
// of the environment the packaged app set up (bundle.ts), so a terminal runs the same service
// code as the app. Where the folder isn't writable, macOS's own administrator prompt does it.
// Files and the prompt are injected, so the tests touch neither.

import { dirname } from "node:path";

export const LINK = "/usr/local/bin/openfleet";

export interface CliToolDeps {
  /** What is at `path` without following a link: a link (with its target), something else,
   *  or nothing. */
  inspect(path: string): Promise<{ kind: "link"; target: string } | { kind: "other" } | null>;
  exists(path: string): Promise<boolean>;
  /** Make the folder and the link as this user; an error with `code` "EACCES" or "EPERM" when
   *  that isn't allowed. */
  link(target: string, path: string): Promise<void>;
  /** Run a shell command as an administrator, after macOS's password prompt. False: the user
   *  cancelled it; a thrown Error: it failed. */
  asAdmin(command: string): Promise<boolean>;
}

export type CliToolResult =
  | { state: "installed" | "already"; link: string; target: string }
  | { state: "cancelled" }
  | { state: "refused"; message: string };

/** A word for a POSIX shell, in single quotes. */
export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

/** Link `link` to `target`, the environment's `openfleet`. Never replaces anything else. */
export async function installCliTool(
  deps: CliToolDeps,
  target: string,
  link = LINK,
): Promise<CliToolResult> {
  if (!(await deps.exists(target))) {
    return {
      state: "refused",
      message: "The service isn't set up yet. Wait until the status bar says Running, then try again.",
    };
  }
  const found = await deps.inspect(link);
  if (found?.kind === "link" && found.target === target) {
    return { state: "already", link, target };
  }
  if (found !== null) {
    const what = found.kind === "link" ? `a link to ${found.target}` : "a file";
    return {
      state: "refused",
      message: `${link} is already ${what}. Remove it first, then try again.`,
    };
  }
  try {
    await deps.link(target, link);
    return { state: "installed", link, target };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code !== "EACCES" && code !== "EPERM") {
      return { state: "refused", message: `Could not link ${link}: ${(error as Error).message}` };
    }
  }
  const command = `mkdir -p ${shellQuote(dirname(link))} && ln -s ${shellQuote(target)} ${shellQuote(link)}`;
  try {
    if (!(await deps.asAdmin(command))) return { state: "cancelled" };
  } catch (error) {
    return { state: "refused", message: `Could not link ${link}: ${(error as Error).message}` };
  }
  return { state: "installed", link, target };
}

/** What the menu's dialog says about a result. */
export function describeCliTool(result: CliToolResult): string {
  switch (result.state) {
    case "installed":
      return `Installed: ${result.link} runs the openfleet command of this app.`;
    case "already":
      return `${result.link} already runs the openfleet command of this app.`;
    case "cancelled":
      return "Nothing was installed.";
    case "refused":
      return result.message;
  }
}

/** The AppleScript that runs `command` as an administrator, for `osascript -e`. */
export function adminScript(command: string): string {
  const quoted = command.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return `do shell script "${quoted}" with administrator privileges`;
}
