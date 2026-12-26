// The recorded trackers of the end-to-end tests and the screenshots answer every read, as the app
// asks again every two minutes: a second read that failed would show its error in the shots.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { recordedGitHub } from "../src/main/recordedForge";

const page = { per_page: "100" };
const issue = {
  number: 12,
  title: "Login fails",
  state: "open",
  labels: [],
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  html_url: "https://github.com/my-org/my-app/issues/12",
};
const list = (state: string, sort: string, response: unknown[]) => ({
  method: "GET",
  path: "/repos/my-org/my-app/issues",
  query: { state, sort, page: "1", ...page },
  response,
});

let dir: string;
let env: Record<string, string>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "recorded-"));
  const file = join(dir, "recordings.json");
  const github = [list("open", "created", [issue]), list("closed", "updated", [])];
  writeFileSync(file, JSON.stringify({ github, linear: [] }));
  env = { OPENFLEET_E2E: "1", OPENFLEET_FORGE_RECORDINGS: file };
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("answers each read of the issues, not only the first", async () => {
  const tracker = await recordedGitHub(env)!({ owner: "my-org", name: "my-app" }, null);
  for (let read = 0; read < 3; read += 1) {
    expect((await tracker.list()).issues.map(({ key }) => key)).toEqual(["12"]);
  }
});

it("still refuses what was never recorded", async () => {
  const tracker = await recordedGitHub(env)!({ owner: "my-org", name: "other" }, null);
  await expect(tracker.list()).rejects.toThrow("can't be reached");
});
