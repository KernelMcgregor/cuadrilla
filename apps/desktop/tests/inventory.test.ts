// What the Skills and tools page says of the service's listing (skills/inventory.ts), and what a
// role's skills offer from it (workflows/SkillPicker.tsx).

import { describe, expect, it } from "vitest";

import {
  asInventory,
  eventName,
  groupOf,
  harnessName,
  placeOf,
  serverSays,
  syncedLast,
  warningsOf,
  type ServerRow,
} from "../src/renderer/skills/inventory";
import { offered } from "../src/renderer/workflows/SkillPicker";
import { inventory, skill } from "./fixtures/inventory";

it("takes only a whole listing", () => {
  expect(asInventory(null)).toBeNull();
  expect(asInventory({ skills: [] })).toBeNull();
  expect(asInventory(inventory())).not.toBeNull();
});

it("names harnesses, places and groups as people do", () => {
  const { harnesses } = inventory();
  expect(["claude", "gemini", "copilot", "new"].map((id) => harnessName(harnesses, id))).toEqual([
    ...["Claude Code", "Gemini", "Copilot", "new"],
  ]);
  const plugin = skill("~/.claude/plugins/x/skills/plan/SKILL.md", {
    source: { kind: "plugin", plugin: "superpowers@market" },
  });
  expect([placeOf(plugin), groupOf(plugin)]).toEqual(["superpowers", "Plugin: superpowers"]);
  expect(groupOf(skill(".claude/skills/a/SKILL.md"))).toBe("This repo");
  expect(groupOf(skill("~/.claude/skills/a/SKILL.md"))).toBe("You");
  const synced = skill("~/.claude/skills/synced/one/two/docs/SKILL.md");
  expect(groupOf(synced)).toBe("Synced from Claude");
  expect(groupOf(skill(".claude/skills/synced/a/SKILL.md"))).toBe("This repo");
  const repos = skill(".claude/skills/a/SKILL.md");
  const mine = skill("~/.claude/skills/z/SKILL.md");
  expect(syncedLast([repos, synced, mine, plugin])).toEqual([repos, mine, synced, plugin]);
  const nested = { source: { kind: "repo", repo: "backend" } } as const;
  expect(groupOf(skill("backend/.claude/skills/a/SKILL.md", nested))).toBe("backend");
});

describe("a skill's warnings", () => {
  const mine = skill("~/.claude/skills/release/SKILL.md");
  const theirs = skill(".claude/skills/release/SKILL.md");
  const same = (...files: string[]) => ({ kind: "same_name", name: "release", files }) as const;

  it("say which of two names Claude Code uses, once", () => {
    const all = inventory({ skills: [theirs, mine], warnings: [same(theirs.file, mine.file)] });
    expect(warningsOf(mine, all)).toEqual([
      "Same name as the repo's release skill; Claude Code uses this one",
    ]);
    expect(warningsOf(theirs, all)).toEqual([]);
  });

  it("claim nothing of Claude Code when it doesn't read both", () => {
    const other = skill(".agents/skills/release/SKILL.md", { harnesses: ["codex"] });
    const all = inventory({ skills: [other, mine], warnings: [same(other.file, mine.file)] });
    expect(warningsOf(mine, all)).toEqual(["Same name as the repo's release skill"]);
  });

  it("name the other one in the repo", () => {
    const other = skill(".agents/skills/release/SKILL.md");
    const all = inventory({ skills: [theirs, other], warnings: [same(theirs.file, other.file)] });
    expect(warningsOf(theirs, all)).toEqual(["Same name as the skill in .agents/skills/release"]);
    expect(warningsOf(other, all)).toEqual(["Same name as the skill in .claude/skills/release"]);
  });

  it("say who misses a skill of the repo, not one of yours", () => {
    const files = [theirs.file, mine.file];
    const missing = ["codex", "gemini"];
    const all = inventory({
      skills: [theirs, mine],
      warnings: [{ kind: "one_harness", name: "release", files, missing }],
    });
    expect(warningsOf(theirs, all)).toEqual(["Only in .claude/skills: Codex and Gemini won't see it"]);
    expect(warningsOf(mine, all)).toEqual([]);
  });
});

it("says that a skill would have a connection used without asking, to no effect", () => {
  const release = skill(".claude/skills/release/SKILL.md");
  const warned = (connection: string | null) =>
    warningsOf(
      release,
      inventory({
        skills: [release],
        warnings: [{ kind: "connection", name: "release", files: [release.file], connection, line: "…" }],
      }),
    );
  expect(warned("sign-in")).toEqual([
    "Wants changes to sign-in made without asking; what you set for it still holds",
  ]);
  expect(warned(null)[0]).toContain("changes to production made");
});

it("says what a skill does otherwise than your profile", () => {
  const release = skill(".claude/skills/release/SKILL.md");
  const warned = (dial: string, value: string, profile: string) =>
    warningsOf(
      release,
      inventory({
        skills: [release],
        warnings: [{ kind: "profile", name: "release", files: [release.file], dial, value, profile }],
      }),
    );
  expect(warned("pull_request", "ready", "you")).toEqual([
    "Opens a pull request; your profile says you open PRs",
  ]);
  expect(warned("commit", "you", "step")).toEqual([
    "Leaves the commits to you; your profile says agents commit each step",
  ]);
  // From a newer service: no raw value shows.
  expect(warned("deploy", "now", "never")).toEqual([]);
});

it("says when a hook runs in words, one it doesn't know too", () => {
  expect(["PreToolUse", "beforeShellExecution", "WorktreeCreate"].map(eventName)).toEqual([
    ...["Before a tool runs", "Before a command runs", "Worktree create"],
  ]);
});

it("says what a server lets an agent do", () => {
  const server = { transport: "stdio", target: "npx", tools: null, env: [], headers: [] };
  const says = (fields: object) => serverSays({ ...server, ...fields } as unknown as ServerRow);
  expect(says({})).toBe("Runs npx; agents can use every tool it offers");
  expect(says({ tools: [] })).toBe("Runs npx; agents can use none of its tools");
  expect(
    says({ transport: "http", target: "https://a.test", tools: ["find", "read"], headers: ["KEY"] }),
  ).toBe("Connects to https://a.test; agents can use find and read. It is given KEY");
});

describe("what a role's skills offer", () => {
  const skills = [
    skill(".claude/skills/release/SKILL.md"),
    skill("~/.claude/skills/release/SKILL.md"),
    skill(".claude/skills/a11y-review/SKILL.md", { description: "Reads the page aloud." }),
    skill(".codex/skills/codex-release/SKILL.md", { routable: false }),
  ];
  const names = (text: string) => offered(text, skills).found.map((each) => each.name);

  it("is every skill once, after `skills:`, but those named and those no agent can get", () => {
    expect(names("Read · skills: ")).toEqual(["release", "a11y-review"]);
    expect(names("skills: release, ")).toEqual(["a11y-review"]);
  });

  it("is what matches by name or description, also before `skills:`", () => {
    expect(names("Read, rel")).toEqual(["release"]);
    expect(names("skills: aloud")).toEqual(["a11y-review"]);
    expect(names("")).toEqual([]);
    expect(names("Read, ")).toEqual([]);
  });

  it("goes in the place of what was typed", () => {
    expect(offered("Read, rel", skills).pick("release")).toBe("Read · skills: release");
    expect(offered("Read · skills: release, a1", skills).pick("a11y-review")).toBe(
      "Read · skills: release, a11y-review",
    );
    expect(offered("skills: release, ", skills).pick("a11y-review")).toBe(
      "skills: release, a11y-review",
    );
  });
});
