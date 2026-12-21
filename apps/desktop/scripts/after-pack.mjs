// electron-builder's afterPack hook: node-pty's spawn-helper comes out of the pnpm store
// without its execute bit (see fixSpawnHelper in src/main/pty.ts), and the packaged app can't
// change files inside its own bundle, so it is fixed here, before the .dmg is made.

import { chmodSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

export default async function afterPack(context) {
  const app = readdirSync(context.appOutDir).find((name) => name.endsWith(".app"));
  if (!app) return;
  const nodePty = join(
    context.appOutDir,
    app,
    "Contents/Resources/app.asar.unpacked/node_modules/node-pty",
  );
  const prebuilds = join(nodePty, "prebuilds");
  const dirs = existsSync(prebuilds)
    ? readdirSync(prebuilds).map((name) => join(prebuilds, name))
    : [];
  for (const dir of [...dirs, join(nodePty, "build/Release")]) {
    const helper = join(dir, "spawn-helper");
    if (existsSync(helper)) chmodSync(helper, 0o755);
  }
}
