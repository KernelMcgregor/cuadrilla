// Build the helper that dictation runs for the Mac's own speech recognition
// (native/speech/main.swift, ADR 0034), into build/speech/cuadrilla-speech. It needs the Xcode
// command line tools. `pnpm package` runs it before electron-builder; run it once by hand to
// dictate in a development run. Elsewhere than on a Mac there is nothing to build.
//
//   node scripts/build-speech.mjs [arm64|x64]

import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ARCHES = { arm64: "arm64", x64: "x86_64" };

/** swiftc's arguments. The Info.plist inside the program says why it asks for speech recognition:
 *  macOS ends a program that asks without a reason. */
export function swiftArgs(arch, source, out) {
  const cpu = ARCHES[arch];
  if (!cpu) throw new Error(`no speech helper for the architecture ${arch}`);
  const plist = ["-sectcreate", "__TEXT", "__info_plist", join(source, "Info.plist")];
  return [
    "-O",
    "-target",
    `${cpu}-apple-macos12.0`,
    join(source, "main.swift"),
    "-o",
    out,
    ...plist.flatMap((each) => ["-Xlinker", each]),
  ];
}

function main() {
  if (process.platform !== "darwin") {
    console.log("The speech helper is for macOS only: nothing to build");
    return;
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const out = join(root, "build", "speech");
  mkdirSync(out, { recursive: true });
  const program = join(out, "cuadrilla-speech");
  const args = swiftArgs(process.argv[2] ?? process.arch, join(root, "native", "speech"), program);
  execFileSync("xcrun", ["swiftc", ...args], { stdio: "inherit" });
  console.log("The speech helper is in build/speech");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`build-speech: ${error.message}`);
    process.exit(1);
  }
}
