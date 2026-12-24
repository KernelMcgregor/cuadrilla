// The screenshot check's list of screens (shots/screens.ts): one per design image, and the
// screens a pull request's files can change.

import { readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { changedScreens, SCREENS } from "../shots/screens";

const names = (files: string[]) => changedScreens(files).map((screen) => screen.name.slice(0, 2));

describe("the screens", () => {
  it("are the design's images, each once", () => {
    const images = readdirSync(join(__dirname, "../../../docs/design"))
      .filter((file) => file.endsWith(".png"))
      .map((file) => file.replace(/\.png$/, ""));
    expect(SCREENS.map((screen) => screen.name)).toEqual(images.toSorted());
  });

  it("draw on renderer folders that exist", () => {
    const folders = readdirSync(join(__dirname, "../src/renderer"));
    for (const screen of SCREENS) for (const use of screen.uses) expect(folders).toContain(use);
  });
});

describe("changedScreens", () => {
  it("is every screen for a file every screen draws on", () => {
    expect(changedScreens(["apps/desktop/src/renderer/design/tokens.css"])).toEqual(SCREENS);
    expect(changedScreens(["apps/desktop/src/renderer/App.tsx"])).toEqual(SCREENS);
  });

  it("is the screens of the folders changed", () => {
    expect(names(["apps/desktop/src/renderer/usage/UsageView.tsx"])).toEqual(["20", "28"]);
    expect(names(["apps/desktop/src/renderer/issues/IssuesPanel.tsx"])).toEqual(["17", "18", "27"]);
  });

  it("is none for a change outside the renderer", () => {
    expect(changedScreens(["services/agentd/src/agentd/store.py", "docs/spec.md"])).toEqual([]);
    expect(changedScreens(["apps/desktop/src/main/index.ts"])).toEqual([]);
  });
});
