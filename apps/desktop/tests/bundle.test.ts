import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  ABOUT_CREDITS,
  bundleLayout,
  forgeBinDir,
  type RunSpec,
  setupService,
  uvEnv,
} from "../src/main/bundle";
import { setupDeps } from "../src/main/system";
// @ts-expect-error: a plain .mjs script, without types
import { FORGE_CLIS, forgeCliUrl, verifyForgeCli } from "../scripts/fetch-forge-clis.mjs";
// @ts-expect-error: a plain .mjs script, without types
import { UV_SHA256, UV_VERSION, uvUrl, verify } from "../scripts/fetch-uv.mjs";

const RESOURCES = "/Applications/cuadrilla.app/Contents/Resources";
const SUPPORT = "/Users/dev/Library/Application Support/cuadrilla";
const LAYOUT = bundleLayout(RESOURCES, SUPPORT);
const LOCK = "version = 1\n";

/** Files in a map, and the processes run; `uv sync` exits with `code` and makes the Python. */
function fakeMachine(code: number | null = 0, output = "Installed 42 packages\n") {
  const files = new Map<string, string>([[join(LAYOUT.serviceDir, "uv.lock"), LOCK]]);
  const runs: RunSpec[] = [];
  const deps = {
    readFile: async (path: string) => files.get(path) ?? null,
    writeFile: async (path: string, text: string) => {
      files.set(path, text);
    },
    exists: async (path: string) => files.has(path),
    digest: async (dir: string) =>
      JSON.stringify([...files].filter(([path]) => path.startsWith(`${dir}/`)).sort()),
    run: async (spec: RunSpec) => {
      runs.push(spec);
      if (code === 0) files.set(LAYOUT.python, "");
      return { code, output };
    },
  };
  return { deps, files, runs };
}

describe("the bundle's layout", () => {
  it("keeps the source and uv in Resources, the environment in the support folder", () => {
    expect(LAYOUT).toEqual({
      serviceDir: `${RESOURCES}/agentd`,
      uv: `${RESOURCES}/bin/uv`,
      venv: `${SUPPORT}/venv`,
      python: `${SUPPORT}/venv/bin/python`,
      cli: `${SUPPORT}/venv/bin/cuadrilla`,
      pythonDir: `${SUPPORT}/python`,
      cacheDir: `${SUPPORT}/cache`,
      stamp: `${SUPPORT}/venv.json`,
    });
  });

  it("matches what electron-builder.yml puts into Resources", () => {
    const config = readFileSync(join(__dirname, "../electron-builder.yml"), "utf8");
    expect(config).toMatch(/from: \.\.\/\.\.\/services\/agentd\n\s+to: agentd\n/);
    expect(config).toMatch(/from: build\/uv\/uv\n\s+to: bin\/uv\n/);
    for (const file of ["pyproject.toml", "uv.lock", "src/**"]) {
      expect(config).toContain(`- ${file}\n`);
    }
    // Links in services/agentd: the root's files themselves.
    expect(config).toMatch(/from: \.\.\/\.\.\/README\.md\n\s+to: agentd\/README\.md\n/);
    expect(config).toMatch(/from: \.\.\/\.\.\/LICENSE\n\s+to: agentd\/LICENSE\n/);
  });
});

describe("the first launch", () => {
  it("syncs the bundled lock into the support folder, then stamps it", async () => {
    const machine = fakeMachine();
    expect(await setupService(machine.deps, LAYOUT, "0.2.0", { HOME: "/Users/dev" })).toBe(
      "installed",
    );
    expect(machine.runs).toEqual([
      {
        command: `${RESOURCES}/bin/uv`,
        args: [
          ...["sync", "--frozen", "--no-dev", "--no-editable", "--reinstall-package", "agentd"],
          ...["--project", `${RESOURCES}/agentd`],
        ],
        cwd: `${RESOURCES}/agentd`,
        env: {
          HOME: "/Users/dev",
          UV_PROJECT_ENVIRONMENT: `${SUPPORT}/venv`,
          UV_PYTHON_INSTALL_DIR: `${SUPPORT}/python`,
          UV_CACHE_DIR: `${SUPPORT}/cache`,
          UV_PYTHON_PREFERENCE: "only-managed",
          UV_NO_CONFIG: "1",
        },
        timeoutMs: 15 * 60_000,
      },
    ]);
    expect(JSON.parse(machine.files.get(LAYOUT.stamp)!)).toEqual({
      version: "0.2.0",
      source: await machine.deps.digest(LAYOUT.serviceDir),
    });
  });

  it("leaves out a virtual environment and uv settings of the user's", () => {
    const env = uvEnv(LAYOUT, {
      PATH: "/usr/bin",
      VIRTUAL_ENV: "/elsewhere/.venv",
      CONDA_PREFIX: "/opt/conda",
      UV_INDEX_URL: "https://example.org/simple",
      UV_PROJECT_ENVIRONMENT: "/elsewhere",
    });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.VIRTUAL_ENV).toBeUndefined();
    expect(env.CONDA_PREFIX).toBeUndefined();
    expect(env.UV_INDEX_URL).toBeUndefined();
    expect(env.UV_PROJECT_ENVIRONMENT).toBe(`${SUPPORT}/venv`);
  });

  it("reuses the environment of the same version and source", async () => {
    const machine = fakeMachine();
    await setupService(machine.deps, LAYOUT, "0.2.0", {});
    expect(await setupService(machine.deps, LAYOUT, "0.2.0", {})).toBe("reused");
    expect(machine.runs).toHaveLength(1);
  });

  it.each([
    ["a new version", "0.3.0", LOCK],
    ["a new lock", "0.2.0", "version = 1\n# changed\n"],
  ])("syncs again for %s", async (_name, version, lock) => {
    const machine = fakeMachine();
    await setupService(machine.deps, LAYOUT, "0.2.0", {});
    machine.files.set(join(LAYOUT.serviceDir, "uv.lock"), lock);
    expect(await setupService(machine.deps, LAYOUT, version, {})).toBe("installed");
    expect(machine.runs).toHaveLength(2);
  });

  // #663: a new build of one version kept running the service of the build before it.
  it("syncs again for a new source of the same version and lock", async () => {
    const machine = fakeMachine();
    const file = join(LAYOUT.serviceDir, "src/agentd/git.py");
    machine.files.set(file, "old");
    await setupService(machine.deps, LAYOUT, "0.3.0", {});
    machine.files.set(file, "new");
    expect(await setupService(machine.deps, LAYOUT, "0.3.0", {})).toBe("installed");
    expect(await setupService(machine.deps, LAYOUT, "0.3.0", {})).toBe("reused");
  });

  it("syncs again over a stamp from before it held the source", async () => {
    const machine = fakeMachine();
    machine.files.set(LAYOUT.stamp, JSON.stringify({ version: "0.3.0", lock: "0a1b" }));
    machine.files.set(LAYOUT.python, "");
    expect(await setupService(machine.deps, LAYOUT, "0.3.0", {})).toBe("installed");
  });

  it("tells sources apart by their files' content and paths", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bundle-"));
    try {
      mkdirSync(join(dir, "src/agentd"), { recursive: true });
      const file = join(dir, "src/agentd/git.py");
      writeFileSync(file, "old");
      const old = await setupDeps.digest(dir);
      expect(await setupDeps.digest(dir)).toBe(old);
      writeFileSync(file, "new");
      const changed = await setupDeps.digest(dir);
      expect(changed).not.toBe(old);
      renameSync(file, join(dir, "src/agentd/moved.py"));
      expect(await setupDeps.digest(dir)).not.toBe(changed);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("syncs again when the environment's Python is gone", async () => {
    const machine = fakeMachine();
    await setupService(machine.deps, LAYOUT, "0.2.0", {});
    machine.files.delete(LAYOUT.python);
    expect(await setupService(machine.deps, LAYOUT, "0.2.0", {})).toBe("installed");
  });

  it("syncs again over a stamp it can't read", async () => {
    const machine = fakeMachine();
    machine.files.set(LAYOUT.stamp, "{not json");
    machine.files.set(LAYOUT.python, "");
    expect(await setupService(machine.deps, LAYOUT, "0.2.0", {})).toBe("installed");
  });

  it("fails with uv's last line and leaves no stamp", async () => {
    const machine = fakeMachine(2, "Resolved 42 packages\nerror: Failed to download Python\n\n");
    await expect(setupService(machine.deps, LAYOUT, "0.2.0", {})).rejects.toThrow(
      "setting up the service failed: error: Failed to download Python",
    );
    expect(machine.files.has(LAYOUT.stamp)).toBe(false);
  });

  it("fails when uv sync times out", async () => {
    const machine = fakeMachine(null, "Downloading cpython-3.14\ntimed out after 15 minutes");
    await expect(setupService(machine.deps, LAYOUT, "0.2.0", {})).rejects.toThrow(
      "setting up the service failed: timed out after 15 minutes",
    );
  });

  it("fails when the bundle has no service", async () => {
    const machine = fakeMachine();
    machine.files.clear();
    await expect(setupService(machine.deps, LAYOUT, "0.2.0", {})).rejects.toThrow(
      "the app has no service in it (uv.lock is missing)",
    );
    expect(machine.runs).toEqual([]);
  });
});

describe("the bundled uv", () => {
  it("is a pinned release, checked against its digest", () => {
    expect(UV_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(uvUrl("arm64")).toBe(
      `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-aarch64-apple-darwin.tar.gz`,
    );
    expect(uvUrl("x64")).toContain("uv-x86_64-apple-darwin.tar.gz");
    expect(() => uvUrl("ia32")).toThrow("no uv for the architecture ia32");
    for (const sha of Object.values(UV_SHA256)) expect(sha).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses an archive whose digest is not the pinned one", () => {
    expect(() => verify("arm64", Buffer.from("not uv"))).toThrow(
      `SHA-256 ${createHash("sha256").update("not uv").digest("hex")}, expected ${UV_SHA256.arm64}`,
    );
  });
});

describe("the bundled gh and glab", () => {
  it("are pinned releases for each architecture, checked against their digests", () => {
    const { gh, glab } = FORGE_CLIS;
    expect(forgeCliUrl("gh", "arm64")).toBe(
      `https://github.com/cli/cli/releases/download/v${gh.version}/gh_${gh.version}_macOS_arm64.zip`,
    );
    expect(forgeCliUrl("gh", "x64")).toContain("_macOS_amd64.zip");
    expect(forgeCliUrl("glab", "arm64")).toBe(
      `https://gitlab.com/gitlab-org/cli/-/releases/v${glab.version}/downloads/glab_${glab.version}_darwin_arm64.tar.gz`,
    );
    expect(forgeCliUrl("glab", "x64")).toContain("_darwin_amd64.tar.gz");
    expect(() => forgeCliUrl("gh", "ia32")).toThrow("no gh for the architecture ia32");
    for (const cli of [gh, glab]) {
      expect(cli.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(Object.keys(cli.sha256).sort()).toEqual(["arm64", "x64"]);
      for (const sha of Object.values(cli.sha256)) expect(sha).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("refuses an archive whose digest is not the pinned one", () => {
    expect(() => verifyForgeCli("glab", "x64", Buffer.from("not glab"))).toThrow(
      `SHA-256 ${createHash("sha256").update("not glab").digest("hex")}, expected ${FORGE_CLIS.glab.sha256.x64}`,
    );
  });

  it("go into Resources/forge, a folder apart from uv's", () => {
    const config = readFileSync(join(__dirname, "../electron-builder.yml"), "utf8");
    expect(config).toMatch(/from: build\/forge\n\s+to: forge\n/);
    expect(forgeBinDir(RESOURCES)).toBe(`${RESOURCES}/forge/bin`);
  });

  it("are named, with their licence, in the About panel", () => {
    expect(ABOUT_CREDITS).toContain("GitHub CLI (gh)");
    expect(ABOUT_CREDITS).toContain("GitLab CLI (glab)");
    expect(ABOUT_CREDITS).toContain("MIT License");
    expect(ABOUT_CREDITS).toContain("Resources/forge/licenses");
  });
});
