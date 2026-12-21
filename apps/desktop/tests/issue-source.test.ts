import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readIssue } from "../src/main/assign";
import { IssueReader } from "../src/main/issues";
import { IssueSourceStore, parseIssueSource } from "../src/main/issueSource";
import { recordedLinear } from "../src/main/recordedForge";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "issue-sources-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("IssueSourceStore", () => {
  it("gives the repo's host until a Linear team is kept, per repo", async () => {
    const store = new IssueSourceStore(home);
    expect(await store.load("/work/my-app")).toEqual({ kind: "host" });
    await store.save("/work/my-app", { kind: "linear", team: "ENG" });
    expect(await new IssueSourceStore(home).load("/work/my-app")).toEqual({
      kind: "linear",
      team: "ENG",
    });
    expect(await store.load("/work/other-app")).toEqual({ kind: "host" });
    await store.save("/work/my-app", { kind: "host" });
    expect(await store.load("/work/my-app")).toEqual({ kind: "host" });
  });

  it("keeps its files apart from the layouts, under the home's desktop folder", async () => {
    await new IssueSourceStore(home).save("/work/my-app", { kind: "linear", team: "ENG" });
    expect(readdirSync(join(home, "desktop"))).toEqual(["issue-sources"]);
  });

  it("refuses what isn't a source, and keeps nothing", async () => {
    const store = new IssueSourceStore(home);
    await expect(store.save("/work/my-app", { kind: "linear", team: "eng" })).rejects.toThrow(
      "not an issue source",
    );
    expect(await store.load("/work/my-app")).toEqual({ kind: "host" });
  });
});

describe("recordedLinear", () => {
  const RECORDED = join(__dirname, "fixtures/forge/linear.json");

  it("is only there in an end-to-end run with recordings", () => {
    expect(recordedLinear({ OPENFLEET_FORGE_RECORDINGS: RECORDED })).toBeNull();
    expect(recordedLinear({ OPENFLEET_E2E: "1" })).toBeNull();
  });

  it("answers the panel and Assign to agent from the end-to-end test's recordings", async () => {
    const file = join(home, "forge.json");
    writeFileSync(file, JSON.stringify({ linear: JSON.parse(readFileSync(RECORDED, "utf8")).issues }));
    const linear = recordedLinear({ OPENFLEET_E2E: "1", OPENFLEET_FORGE_RECORDINGS: file })!;
    const deps = {
      run: async () => Promise.reject(new Error("no git")),
      forge: async () => Promise.reject(new Error("no host")),
      linear,
      now: () => 0,
    };
    const ENG = { kind: "linear", team: "ENG" } as const;
    const listed = await new IssueReader(deps).read("/work/my-app", ENG);
    expect(listed.ok && listed.me).toBe("dev-one");
    expect(listed.ok && listed.issues.map((i) => [i.key, i.milestone, i.blockedBy])).toEqual([
      ["ENG-12", "v1.0", []],
      ["ENG-14", "v1.0", ["ENG-12"]],
      ["ENG-15", null, []],
    ]);
    const refused = await readIssue(deps, "/work/my-app", "ENG-15", ENG);
    expect(refused.ok && refused.issue.refusal).toBe(
      "ENG-15 needs its owner's decision before an agent can take it.",
    );
    const login = await readIssue(deps, "/work/my-app", "ENG-12", ENG);
    expect(login.ok && [login.issue.refusal, login.issue.readOnly]).toEqual([null, true]);
  });
});

describe("parseIssueSource", () => {
  it("takes the host, or a Linear team by its key, and drops anything else", () => {
    expect(parseIssueSource({ kind: "host", team: "ENG" })).toEqual({ kind: "host" });
    expect(parseIssueSource({ kind: "linear", team: "ENG", extra: 1 })).toEqual({
      kind: "linear",
      team: "ENG",
    });
    for (const value of [null, "host", { kind: "linear" }, { kind: "linear", team: "ENG-1" }]) {
      expect(parseIssueSource(value)).toBeNull();
    }
  });
});
