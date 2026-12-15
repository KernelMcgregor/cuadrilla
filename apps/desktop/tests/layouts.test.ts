import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LayoutStore } from "../src/main/layouts";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "layouts-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("LayoutStore", () => {
  it("loads what it saved, per repo", async () => {
    const store = new LayoutStore(home);
    await store.save("my-app", { version: 1, widths: { left: 300 } });
    await store.save("other-app", { version: 1, widths: { left: 400 } });
    expect(await store.load("my-app")).toEqual({ version: 1, widths: { left: 300 } });
    expect(await store.load("other-app")).toEqual({ version: 1, widths: { left: 400 } });
    // A new store on the same home, as after a restart.
    expect(await new LayoutStore(home).load("my-app")).toEqual({
      version: 1,
      widths: { left: 300 },
    });
  });

  it("keeps the files under the home's desktop/layouts, named by a digest of the repo", async () => {
    const store = new LayoutStore(home);
    await store.save("~/src/my-app", { version: 1 });
    const files = readdirSync(join(home, "desktop", "layouts"));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^[0-9a-f]{16}\.json$/);
  });

  it("gives null for a repo with no saved layout, or a file that isn't JSON", async () => {
    const store = new LayoutStore(home);
    expect(await store.load("my-app")).toBeNull();
    await store.save("my-app", { version: 1 });
    const dir = join(home, "desktop", "layouts");
    writeFileSync(join(dir, readdirSync(dir)[0]), "{not json");
    expect(await store.load("my-app")).toBeNull();
  });

  it("replaces the file atomically and leaves no temporary file", async () => {
    const store = new LayoutStore(home);
    await Promise.all([1, 2, 3, 4, 5].map((n) => store.save("my-app", { version: 1, n })));
    expect(readdirSync(join(home, "desktop", "layouts"))).toHaveLength(1);
    expect(await store.load("my-app")).toEqual({ version: 1, n: 5 });
  });

  it("refuses a layout that is too large", async () => {
    const store = new LayoutStore(home);
    await expect(store.save("my-app", { big: "x".repeat(70_000) })).rejects.toThrow(/too large/);
    mkdirSync(join(home, "desktop", "layouts"), { recursive: true });
    expect(readdirSync(join(home, "desktop", "layouts"))).toEqual([]);
  });
});
