// Fetch the uv that openfleet.app bundles (src/main/bundle.ts): a pinned release of
// astral-sh/uv for this Mac's architecture, checked against its published SHA-256, extracted
// to build/uv/uv. `pnpm package` runs it before electron-builder.
//
//   node scripts/fetch-uv.mjs [arm64|x64]

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const UV_VERSION = "0.13.10";
// From the release's uv-<target>.tar.gz.sha256 files.
export const UV_SHA256 = {
  arm64: "e419bf07533bdbf48795fc793601c834dd79db57a8c49ce8e25cfe3a8639958d",
  x64: "153e03197588204c04fc4c81cc4bafbfa4280222a385e4ee36a87aeec0ae63b4",
};
const TARGETS = { arm64: "aarch64-apple-darwin", x64: "x86_64-apple-darwin" };

export function uvUrl(arch) {
  const target = TARGETS[arch];
  if (!target) throw new Error(`no uv for the architecture ${arch}`);
  return `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${target}.tar.gz`;
}

/** Throws unless `data` has the pinned digest of `arch`'s archive. */
export function verify(arch, data) {
  const found = createHash("sha256").update(data).digest("hex");
  if (found !== UV_SHA256[arch]) {
    throw new Error(`uv ${UV_VERSION} for ${arch}: SHA-256 ${found}, expected ${UV_SHA256[arch]}`);
  }
}

async function main() {
  const arch = process.argv[2] ?? process.arch;
  const out = join(dirname(fileURLToPath(import.meta.url)), "..", "build", "uv");
  const stamp = join(out, "VERSION");
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === `${UV_VERSION} ${arch}\n`) {
    console.log(`uv ${UV_VERSION} (${arch}) is in build/uv`);
    return;
  }
  const response = await fetch(uvUrl(arch));
  if (!response.ok) throw new Error(`fetching uv: HTTP ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  verify(arch, data);
  const work = mkdtempSync(join(tmpdir(), "openfleet-uv-"));
  try {
    const archive = join(work, "uv.tar.gz");
    writeFileSync(archive, data);
    execFileSync("tar", ["-xzf", archive, "-C", work]);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    const binary = join(work, `uv-${TARGETS[arch]}`, "uv");
    writeFileSync(join(out, "uv"), readFileSync(binary));
    chmodSync(join(out, "uv"), 0o755);
    writeFileSync(stamp, `${UV_VERSION} ${arch}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  console.log(`uv ${UV_VERSION} (${arch}) fetched into build/uv`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`fetch-uv: ${error.message}`);
    process.exit(1);
  });
}
