// The real dependencies of the service supervisor, the agentd client and the graph: fetch,
// child processes, timers, the home, git.

import { execFile, spawn as spawnProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { access, lstat, mkdir, readdir, readFile, readlink, realpath, rmdir, stat, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";

import type { AgentdDeps } from "./agentd";
import type { SetupDeps } from "./bundle";
import { adminScript, type CliToolDeps } from "./cliTool";
import type { FolderSystem } from "./folders";
import type { GitRunner } from "./git";
import type { NewFolderDeps } from "./newFolder";
import { READ_LIMIT, type ReleaseDeps } from "./release";
import { gitReason, reasonLines } from "./source";
import type { Child, Deps, SpawnSpec } from "./service";

/** The service's home: ORCH_HOME, else ~/.orchestrator (as `config.home()` in agentd). */
export function orchHome(env: Record<string, string | undefined>): string {
  const home = env.ORCH_HOME || "~/.orchestrator";
  return home === "~" || home.startsWith("~/") ? join(homedir(), home.slice(1)) : home;
}

/** The digest `/api/ping` reports for a home: the first 16 hex characters of the SHA-256 of
 *  its resolved path. The service creates the home, so it is created here before resolving. */
export function homeDigest(home: string): string {
  mkdirSync(home, { recursive: true });
  return createHash("sha256").update(realpathSync(home)).digest("hex").slice(0, 16);
}

// Temporary (#807): comes out before the pull request.
export async function getJson(url: string): Promise<unknown> {
  const at = Date.now();
  try {
    const reply = await getJson0(url);
    console.error(`probe: ${at} ping ${Date.now() - at}ms ok`);
    return reply;
  } catch (error) {
    const { name, message, cause } = error as Error & { cause?: Error };
    console.error(`probe: ${at} ping ${Date.now() - at}ms ${name} ${message} / ${cause?.message}`);
    throw error;
  }
}

async function getJson0(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
  if (!response.ok) return null;
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** Start the service in a process group of its own on Unix, so a kill reaches `uv` and the
 *  Python process it runs. */
export function spawn(spec: SpawnSpec): Child {
  const group = process.platform !== "win32";
  const proc = spawnProcess(spec.command, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    detached: group,
    stdio: ["ignore", "inherit", "inherit"],
  });
  let exited = false;
  const waiting: (() => void)[] = [];
  const done = () => {
    if (exited) return;
    exited = true;
    for (const callback of waiting.splice(0)) callback();
  };
  proc.on("exit", done);
  proc.on("error", (error) => {
    console.error(`service: ${error.message}`);
    done();
  });
  return {
    pid: proc.pid ?? null,
    kill(signal) {
      if (exited) return;
      try {
        if (group && proc.pid) process.kill(-proc.pid, signal);
        else proc.kill(signal);
      } catch {
        // Already gone.
      }
    },
    onExit(callback) {
      if (exited) callback();
      else waiting.push(callback);
    },
  };
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
  });
}

export const systemDeps: Deps = { getJson, spawn, sleep };

export const agentdDeps: AgentdDeps = { fetch: (url, init) => fetch(url, init), sleep };

/** GET for the release check: no redirect followed (a 3xx comes back as it is), no cookie or
 *  credential, and at most READ_LIMIT + 1 bytes of the body read. */
export const releaseDeps: ReleaseDeps = {
  async get(url, headers, timeoutMs) {
    const response = await fetch(url, {
      headers,
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return {
      status: response.status,
      async text() {
        const reader = response.body?.getReader();
        if (!reader) return "";
        const chunks: Uint8Array[] = [];
        let size = 0;
        while (size <= READ_LIMIT) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          size += value.byteLength;
        }
        await reader.cancel().catch(() => undefined);
        return Buffer.concat(chunks).subarray(0, READ_LIMIT + 1).toString("utf8");
      },
    };
  },
};

/** Files and uv for the packaged app's setup (bundle.ts). The output kept is the last 64 KB. */
export const setupDeps: SetupDeps = {
  async readFile(path) {
    try {
      return await readFile(path, "utf8");
    } catch {
      return null;
    }
  },
  async writeFile(path, text) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  },
  async exists(path) {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  },
  async digest(dir) {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    const files = entries
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort();
    const hash = createHash("sha256");
    for (const file of files) {
      const content = createHash("sha256").update(await readFile(file)).digest("hex");
      hash.update(`${relative(dir, file)}\0${content}\n`);
    }
    return hash.digest("hex");
  },
  run(spec) {
    return new Promise((resolve) => {
      let output = "";
      const keep = (chunk: Buffer) => {
        output = (output + chunk.toString("utf8")).slice(-65_536);
      };
      const proc = spawnProcess(spec.command, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      proc.stdout.on("data", keep);
      proc.stderr.on("data", keep);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        proc.kill("SIGKILL");
      }, spec.timeoutMs);
      proc.on("error", (error) => {
        clearTimeout(timer);
        resolve({ code: null, output: `${output}\n${error.message}` });
      });
      proc.on("close", (code) => {
        clearTimeout(timer);
        const minutes = Math.round(spec.timeoutMs / 60_000);
        resolve(
          timedOut
            ? { code: null, output: `${output}\ntimed out after ${minutes} minutes` }
            : { code, output },
        );
      });
    });
  },
};

/** The file system and macOS's administrator prompt for "Install Command Line Tool…". */
export const cliToolDeps: CliToolDeps = {
  async inspect(path) {
    try {
      const stat = await lstat(path);
      return stat.isSymbolicLink()
        ? { kind: "link", target: await readlink(path) }
        : { kind: "other" };
    } catch {
      return null;
    }
  },
  async exists(path) {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  },
  async link(target, path) {
    await mkdir(dirname(path), { recursive: true });
    await symlink(target, path);
  },
  asAdmin(command) {
    return new Promise((resolve, reject) => {
      execFile("osascript", ["-e", adminScript(command)], (error, _stdout, stderr) => {
        if (!error) return resolve(true);
        if (String(stderr).includes("(-128)")) return resolve(false); // the user cancelled
        reject(new Error(String(stderr).trim() || error.message));
      });
    });
  },
};

/** The command a failure names, not a setting before it (`-c core.fsmonitor=false`). */
const commandOf = (args: readonly string[]) =>
  `git ${args.find((arg, i) => !arg.startsWith("-") && args[i - 1] !== "-c")}`;

/** `git` for the graph. Optional locks are off, so a read never blocks an agent's commit. The
 *  error names only the subcommand: stderr may hold the repo's paths. */
export const runGit: GitRunner = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        timeout: 15_000,
      },
      (error, stdout) => (error ? reject(new Error(`${commandOf(args)} failed`)) : resolve(stdout)),
    );
  });

/** How long Fetch, Pull, Push or Commit may take: a slow remote, a large repo, its hooks. */
export const REMOTE_GIT_MS = 120_000;

/** `git` for Source control's actions, which you started and wait for. It never asks for a password
 *  (there is no terminal to type it in), and its error is git's own reason, in English and
 *  without credentials, for the Source control view to show. */
export const runGitRemote: GitRunner = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        timeout: REMOTE_GIT_MS,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        const name = commandOf(args);
        if (error.killed) return reject(new Error(`${name} took too long and was stopped.`));
        reject(new Error(gitReason(stderr, reasonLines(args)) || `${name} failed.`));
      },
    );
  });

/** The disk and `git` for Open Folder (folders.ts), in English: it reads git's reasons. */
export const folderSystem: FolderSystem = {
  async isDirectory(path) {
    try {
      return (await stat(path)).isDirectory();
    } catch {
      return false;
    }
  },
  realPath: (path) => realpath(path),
  git: (args, cwd) =>
    new Promise((resolve) => {
      execFile(
        "git",
        args,
        { cwd, env: { ...process.env, LC_ALL: "C" }, encoding: "utf8", timeout: 15_000 },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === "number" ? error.code : null;
          resolve({ code, stdout, stderr });
        },
      );
    }),
};

/** How long a clone may take: a large repository on a slow line. */
const CLONE_MS = 30 * 60_000;

/** The disk and `git clone` for Clone repository… and New project (newFolder.ts). */
export const newFolderSystem: Pick<NewFolderDeps, "cloneGit" | "makeDirectory" | "removeEmpty"> = {
  cloneGit: (args, cwd) =>
    new Promise((resolve, reject) => {
      const env = {
        ...process.env,
        LC_ALL: "C",
        // No terminal to type a password in; and over HTTP, a minute without data ends it.
        GIT_TERMINAL_PROMPT: "0",
        GIT_HTTP_LOW_SPEED_LIMIT: "1",
        GIT_HTTP_LOW_SPEED_TIME: "60",
      };
      execFile(
        "git",
        args,
        { cwd, env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: CLONE_MS },
        (error, stdout, stderr) => {
          if (error?.killed) return reject(new Error("it took too long and was stopped."));
          const code = error === null ? 0 : typeof error.code === "number" ? error.code : null;
          resolve({ code, stdout, stderr });
        },
      );
    }),
  makeDirectory: (path) => mkdir(path),
  removeEmpty: (path) => rmdir(path),
};
