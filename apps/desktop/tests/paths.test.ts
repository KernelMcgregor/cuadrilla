import { describe, expect, it } from "vitest";

import { placesOf, shortener } from "../src/renderer/chat/paths";
import { agent, live } from "./fixtures/live";

const HOME = "/Users/dev";
const TREE = `${HOME}/.orchestrator/worktrees/my-app/fix-login-3f2a`;
const shorten = shortener({ home: HOME, states: [`${HOME}/.orchestrator`] });

describe("shortener", () => {
  it.each([
    [`${TREE}/backend/app/routers/users.py`, "backend/app/routers/users.py"],
    [`cd ${TREE} && ls`, "cd my-app && ls"],
    [`It is in ${TREE}.`, "It is in my-app."],
    [`"${TREE}/" and '${TREE}'`, `"my-app/" and 'my-app'`],
    [`${TREE}/.env, ${TREE}/src/**`, ".env, src/**"],
    [`${TREE}/$id.tsx`, "$id.tsx"],
    [`${TREE}/+page.svelte`, "+page.svelte"],
    [`${TREE}/{a,b}.ts`, "{a,b}.ts"],
    [`in ${TREE}/.`, "in my-app/."],
    [`~/.orchestrator/worktrees/my-app/w-1/a.ts`, "a.ts"],
    [`$HOME/.orchestrator/worktrees/my-app/w-1/a.ts`, "a.ts"],
    [`${HOME}/Downloads/my-app`, "~/Downloads/my-app"],
    [`file://${HOME}/a.ts:12`, "file://~/a.ts:12"],
    [HOME, "~"],
    [`${HOME}/.orchestrator/logs/run-1/result.md`, "cuadrilla/logs/run-1/result.md"],
    [`${HOME}/.orchestrator`, "cuadrilla"],
  ])("writes %s short", (text, shown) => {
    expect(shorten(text)).toBe(shown);
  });

  it.each([
    "src/api.ts",
    "/etc/hosts",
    "open /home/settings",
    "/Users/developer/a.ts",
    "/Users/dev-2/a.ts",
    "~/.orchestrator-old/a",
  ])("leaves %s", (text) => {
    expect(shorten(text)).toBe(text);
  });

  it("leaves everything when no place is known", () => {
    expect(shortener({ home: null, states: [] })(TREE)).toBe(TREE);
  });
});

describe("placesOf", () => {
  it("knows the home and a state folder of its own from the agents' worktrees", () => {
    const state = live([agent("w-1", { cwd: "/data/state/worktrees/my-app/w-1" })]);
    state.projects[0].path = "/home/dev/src/my-app";
    const places = placesOf(state);
    expect(places).toEqual({
      home: "/home/dev",
      states: ["/data/state", "/home/dev/.orchestrator"],
    });
    expect(shortener(places)("/data/state/worktrees/my-app/w-1/a.ts /data/state/logs")).toBe(
      "a.ts cuadrilla/logs",
    );
  });

  it("knows none without a state", () => {
    expect(placesOf(null)).toEqual({ home: null, states: [] });
  });
});
