// The real dependencies of the terminals: node-pty and the file system.

import { execFile } from "node:child_process";
import { accessSync, chmodSync, constants, existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import * as nodePty from "node-pty";

import type { TerminalDeps } from "./terminals";

/** node-pty 1.1.0's macOS prebuilds ship `spawn-helper` without its execute bit (a pnpm
 *  install keeps the mode the tarball has), and every spawn then fails with "posix_spawnp
 *  failed". Give it back before the first terminal. */
export function fixSpawnHelper(): void {
  if (process.platform !== "darwin") return;
  // In the packaged app node-pty's files are outside the asar archive (electron-builder.yml),
  // and its spawn-helper is fixed when the app is built (scripts/after-pack.mjs).
  const root = dirname(require.resolve("node-pty/package.json")).replace(
    /app\.asar(?!\.unpacked)/,
    "app.asar.unpacked",
  );
  for (const dir of [`prebuilds/darwin-${process.arch}`, "build/Release"]) {
    const helper = join(root, dir, "spawn-helper");
    if (!existsSync(helper)) continue;
    try {
      accessSync(helper, constants.X_OK);
    } catch {
      chmodSync(helper, 0o755);
    }
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

const run = promisify(execFile);
const ps = async (field: string, pid: number) =>
  (await run("ps", ["-ww", "-o", `${field}=`, "-p", String(pid)], { timeout: 2000 })).stdout.trim();

/** The terminal's foreground process group is led by the program the shell started, or by the
 *  shell itself at its prompt. */
async function foreground(pid: number): Promise<string | null> {
  const group = Number(await ps("tpgid", pid));
  if (!Number.isInteger(group) || group <= 0 || group === pid) return null;
  // The leader may have ended while the rest of its pipeline runs.
  return ps("args", group).catch(() => "");
}

/** A terminal's first process leads a group with its own pid; a shell that takes one command
 *  (`-c`) keeps all it starts in it. */
function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false; // none left; on macOS also EPERM, for those that ended and are not reaped yet
  }
}

function killGroup(pid: number, signal: string): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // They have ended.
  }
}

export const terminalDeps: TerminalDeps = {
  spawn: (file, args, options) => nodePty.spawn(file, args, options),
  isDirectory,
  foreground,
  groupAlive,
  killGroup,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  env: process.env,
  platform: process.platform,
};
