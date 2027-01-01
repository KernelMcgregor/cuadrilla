import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
const ev = createRequire(realpathSync("apps/desktop/node_modules/electron-vite/package.json"));
const vite = createRequire(realpathSync(ev.resolve("vite/package.json")));
const { rolldown } = await import(vite.resolve("rolldown"));
const b = await rolldown({ input: "./.probe807/driver.ts", platform: "node", external: ["electron"] });
await b.write({ file: ".probe807/driver.mjs", format: "esm", codeSplitting: false });
