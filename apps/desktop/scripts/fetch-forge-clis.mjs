// Fetch the gh and glab that cuadrilla.app bundles, for a computer without them: pinned releases
// of the GitHub CLI and the GitLab CLI (both MIT) for this Mac's architecture, each checked
// against its published SHA-256, extracted with their licences to build/forge/. The app puts
// Resources/forge/bin last on its PATH (src/main/shellPath.ts), so the user's own wins.
// `pnpm package` runs it before electron-builder.
//
//   node scripts/fetch-forge-clis.mjs [arm64|x64]

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Digests from each release's checksums file.
export const FORGE_CLIS = {
  gh: {
    version: "2.108.0",
    sha256: {
      arm64: "1d64e18a3b08c9c22109179b4c7e71efee59851afdcf36a67f0dbedbb77dc509",
      x64: "6cbee34b495083414c5d24539741b1cd0628ac96f8ee1007ca205f1a4a3f50c4",
    },
  },
  glab: {
    version: "1.141.0",
    sha256: {
      arm64: "e2329708f9879a893ade8c74f77c5ad016f3699d8a10832d6d2cfe368c276a01",
      x64: "d8b08fddac6a0e5b64af8a850fdc48bf02c770eb5ab2a1bbaea35e4b55735fb4",
    },
  },
};
const ARCHES = { arm64: "arm64", x64: "amd64" };

/** The archive's name, and where the binary and the licence are inside it. */
function archive(cli, arch) {
  const a = ARCHES[arch];
  if (!a) throw new Error(`no ${cli} for the architecture ${arch}`);
  const { version } = FORGE_CLIS[cli];
  if (cli === "gh") {
    const top = `gh_${version}_macOS_${a}`;
    return { name: `${top}.zip`, binary: `${top}/bin/gh`, licence: `${top}/LICENSE` };
  }
  return { name: `glab_${version}_darwin_${a}.tar.gz`, binary: "bin/glab", licence: "LICENSE" };
}

export function forgeCliUrl(cli, arch) {
  const { name } = archive(cli, arch);
  const { version } = FORGE_CLIS[cli];
  return cli === "gh"
    ? `https://github.com/cli/cli/releases/download/v${version}/${name}`
    : `https://gitlab.com/gitlab-org/cli/-/releases/v${version}/downloads/${name}`;
}

/** Throws unless `data` has the pinned digest of `cli`'s archive for `arch`. */
export function verifyForgeCli(cli, arch, data) {
  const { version, sha256 } = FORGE_CLIS[cli];
  const found = createHash("sha256").update(data).digest("hex");
  if (found !== sha256[arch]) {
    throw new Error(`${cli} ${version} for ${arch}: SHA-256 ${found}, expected ${sha256[arch]}`);
  }
}

async function fetchCli(cli, arch, out, work) {
  const { name, binary, licence } = archive(cli, arch);
  const response = await fetch(forgeCliUrl(cli, arch));
  if (!response.ok) throw new Error(`fetching ${cli}: HTTP ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  verifyForgeCli(cli, arch, data);
  const dir = join(work, cli);
  mkdirSync(dir);
  const file = join(work, name);
  writeFileSync(file, data);
  if (name.endsWith(".zip")) execFileSync("unzip", ["-q", file, "-d", dir]);
  else execFileSync("tar", ["-xzf", file, "-C", dir]);
  writeFileSync(join(out, "bin", cli), readFileSync(join(dir, binary)));
  chmodSync(join(out, "bin", cli), 0o755);
  writeFileSync(join(out, "licenses", `${cli}.txt`), readFileSync(join(dir, licence)));
}

async function main() {
  const arch = process.argv[2] ?? process.arch;
  const out = join(dirname(fileURLToPath(import.meta.url)), "..", "build", "forge");
  const stamp = join(out, "VERSION");
  const want = `gh ${FORGE_CLIS.gh.version} glab ${FORGE_CLIS.glab.version} ${arch}\n`;
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === want) {
    console.log(`${want.trim()} is in build/forge`);
    return;
  }
  const work = mkdtempSync(join(tmpdir(), "cuadrilla-forge-"));
  try {
    rmSync(out, { recursive: true, force: true });
    mkdirSync(join(out, "bin"), { recursive: true });
    mkdirSync(join(out, "licenses"), { recursive: true });
    for (const cli of Object.keys(FORGE_CLIS)) await fetchCli(cli, arch, out, work);
    writeFileSync(stamp, want);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  console.log(`${want.trim()} fetched into build/forge`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`fetch-forge-clis: ${error.message}`);
    process.exit(1);
  });
}
