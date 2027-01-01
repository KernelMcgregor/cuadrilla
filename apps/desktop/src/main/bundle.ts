// The service inside the packaged app (#83): cuadrilla.app carries the agentd service's source
// and a pinned uv in its Resources. On launch the bundled uv installs Python and the service's
// environment into the app's support folder (~/Library/Application Support/cuadrilla), once per
// build of the app: later launches reuse it while the bundled source is the same (#663). Files
// and processes are injected, so the tests run without uv or the network.

import { join } from "node:path";

export interface BundleLayout {
  /** The service's source in the bundle: pyproject.toml, uv.lock, README.md, LICENSE, src/. */
  serviceDir: string;
  /** The bundled uv. */
  uv: string;
  /** The service's environment, its Python, and what uv keeps, in the support folder. */
  venv: string;
  python: string;
  /** The environment's `cuadrilla` command, which "Install Command Line Tool…" links. */
  cli: string;
  pythonDir: string;
  cacheDir: string;
  /** What the environment was made from: the app's version and the source's digest. */
  stamp: string;
}

/** Where things are, given Electron's `process.resourcesPath` and `app.getPath("userData")`. */
export function bundleLayout(resources: string, support: string): BundleLayout {
  return {
    serviceDir: join(resources, "agentd"),
    uv: join(resources, "bin", "uv"),
    venv: join(support, "venv"),
    python: join(support, "venv", "bin", "python"),
    cli: join(support, "venv", "bin", "cuadrilla"),
    pythonDir: join(support, "python"),
    cacheDir: join(support, "cache"),
    stamp: join(support, "venv.json"),
  };
}

/** The bundled gh and glab (scripts/fetch-forge-clis.mjs), a folder of their own so that the
 *  PATH which falls back on them (shellPath.ts) doesn't also carry the bundled uv. */
export function forgeBinDir(resources: string): string {
  return join(resources, "forge", "bin");
}

/** The About panel's credits: the programs the app bundles, under their own licences (NOTICE). */
export const ABOUT_CREDITS =
  "Includes the GitHub CLI (gh) and the GitLab CLI (glab), each under the MIT License. " +
  "Their licence texts are in the app's Resources/forge/licenses. " +
  "A gh or glab you installed yourself is used instead.";

export interface RunSpec {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  /** Killed after this long, which is then a failure. */
  timeoutMs: number;
}

/** A first setup downloads Python and the packages: generous, but not forever. */
export const SETUP_TIMEOUT_MS = 15 * 60_000;

export interface SetupDeps {
  /** The file's text, or null when it doesn't exist. */
  readFile(path: string): Promise<string | null>;
  writeFile(path: string, text: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** A digest of every file under the folder, by path and content. */
  digest(dir: string): Promise<string>;
  /** Run to the end: the exit code (null: killed or not started) and the output, both streams. */
  run(spec: RunSpec): Promise<{ code: number | null; output: string }>;
}

interface Stamp {
  version: string;
  /** The bundled service's: two builds of one version differ in it. */
  source: string;
}

/** The environment uv runs with: the app's own, without a virtual environment or uv settings
 *  of the user's that would point it elsewhere, and with its Python, environment and cache in
 *  the support folder. */
export function uvEnv(
  layout: BundleLayout,
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const clean = Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => name !== "VIRTUAL_ENV" && name !== "CONDA_PREFIX" && !name.startsWith("UV_"),
    ),
  );
  return {
    ...clean,
    UV_PROJECT_ENVIRONMENT: layout.venv,
    UV_PYTHON_INSTALL_DIR: layout.pythonDir,
    UV_CACHE_DIR: layout.cacheDir,
    // Python 3.14 as uv installs it, never one of the machine's, which may change under us.
    UV_PYTHON_PREFERENCE: "only-managed",
    UV_NO_CONFIG: "1",
  };
}

/** The last line of a process's output that says something, for a one-line error. */
function lastLine(output: string): string {
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.at(-1) ?? "no output";
}

/** Make the service's environment unless the one there was made from this version and source.
 *  "reused" or "installed"; a failure is a thrown Error with a one-line reason, and leaves no
 *  stamp, so the next launch tries again. */
export async function setupService(
  deps: SetupDeps,
  layout: BundleLayout,
  version: string,
  env: Record<string, string | undefined>,
): Promise<"reused" | "installed"> {
  if (!(await deps.exists(join(layout.serviceDir, "uv.lock")))) {
    throw new Error("the app has no service in it (uv.lock is missing)");
  }
  const wanted: Stamp = { version, source: await deps.digest(layout.serviceDir) };
  const text = await deps.readFile(layout.stamp);
  let found: Partial<Stamp> = {};
  try {
    found = text === null ? {} : (JSON.parse(text) as Partial<Stamp>);
  } catch {
    found = {};
  }
  if (
    found.version === wanted.version &&
    found.source === wanted.source &&
    (await deps.exists(layout.python))
  ) {
    return "reused";
  }
  const result = await deps.run({
    command: layout.uv,
    // --frozen: exactly the bundled lock; --no-editable: the environment keeps no link into the
    // bundle, which an update of the app replaces. --reinstall-package: uv takes the service it
    // installed before for the same one while its version is, whatever its source says now.
    args: [
      ...["sync", "--frozen", "--no-dev", "--no-editable", "--reinstall-package", "agentd"],
      ...["--project", layout.serviceDir],
    ],
    cwd: layout.serviceDir,
    env: uvEnv(layout, env),
    timeoutMs: SETUP_TIMEOUT_MS,
  });
  if (result.code !== 0) {
    throw new Error(`setting up the service failed: ${lastLine(result.output)}`);
  }
  await deps.writeFile(layout.stamp, `${JSON.stringify(wanted)}\n`);
  return "installed";
}
