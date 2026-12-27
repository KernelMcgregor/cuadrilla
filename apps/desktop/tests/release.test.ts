import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  checkRelease,
  checksAtLaunch,
  compareKeys,
  describeRelease,
  isReleasePage,
  LATEST_URL,
  PROJECT_URL,
  READ_LIMIT,
  RELEASES,
  ReleaseChecker,
  type ReleaseDeps,
  releaseKey,
  type ReleaseStatus,
} from "../src/main/release";

const ROOT = join(__dirname, "../../..");

/** A fake GitHub: one answer (status and body, or a thrown error), and the requests seen. */
function fakeGitHub(answer: { status: number; body?: string } | Error) {
  const requests: { url: string; headers: Record<string, string>; timeoutMs: number }[] = [];
  const deps: ReleaseDeps = {
    async get(url, headers, timeoutMs) {
      requests.push({ url, headers, timeoutMs });
      if (answer instanceof Error) throw answer;
      return { status: answer.status, text: async () => answer.body ?? "" };
    },
  };
  return { deps, requests };
}

const release = (tag: string, page = `${RELEASES}/tag/${tag}`) =>
  fakeGitHub({ status: 200, body: JSON.stringify({ tag_name: tag, html_url: page }) });

describe("the app's version", () => {
  it("is the service's, and the repository is pyproject's Homepage", () => {
    const pyproject = readFileSync(join(ROOT, "services/agentd/pyproject.toml"), "utf8");
    const app = JSON.parse(readFileSync(join(ROOT, "apps/desktop/package.json"), "utf8"));
    expect(app.version).toBe(/^version = "([^"]+)"$/m.exec(pyproject)?.[1]);
    expect(PROJECT_URL).toBe(/^Homepage = "([^"]+)"$/m.exec(pyproject)?.[1]);
    expect(LATEST_URL).toBe("https://api.github.com/repos/KernelMcgregor/cuadrilla/releases/latest");
  });
});

describe("versions", () => {
  it.each([
    ["0.10.0", "0.9.1", 1],
    ["1.0", "1.0.0", 0],
    ["0.2.0", "0.2.0rc1", 1],
    ["0.2.0.dev3", "0.2.0", -1],
    ["0.2.0.post1", "0.2.0", 1],
    ["0.2.0-1", "0.2.0.post1", 0],
    ["0.2.0rc2", "0.2.0rc1", 1],
    ["0.2.0b1", "0.2.0a9", 1],
    ["0.2.0a1", "0.2.0.dev9", 1],
    ["0.2.0rc1", "0.2.0rc1.dev2", 1],
    ["0.2.0.post1.dev1", "0.2.0", 1],
    ["0.2.0.RC1", "0.2.0rc1", 0],
    ["0.2.0+abc.1", "0.2.0", 0],
    ["v0.2.0", "0.2.0", 0],
    ["0.1.1rc1", "0.1.0", 1],
    ["1.0.1", "1.0", 1],
  ])("%s against %s is %i, as the service orders them", (a, b, order) => {
    const [ka, kb] = [releaseKey(a), releaseKey(b)];
    expect(ka).not.toBeNull();
    expect(kb).not.toBeNull();
    expect(compareKeys(ka!, kb!)).toBe(order);
  });

  it.each(["latest", "0.2.0\u001b[31m", "0.2.0 rc1", "0.2.0+"])("%j is not a version", (text) => {
    expect(releaseKey(text)).toBeNull();
  });
});

describe("the check", () => {
  it("asks GitHub's latest release with a fixed User-Agent and nothing else", async () => {
    const github = release("v0.2.0");
    await checkRelease(github.deps, "0.1.0");
    expect(github.requests).toEqual([
      { url: LATEST_URL, headers: { "User-Agent": "cuadrilla" }, timeoutMs: 10_000 },
    ]);
  });

  it.each<[string, ReleaseStatus["state"]]>([
    ["v0.2.0", "newer"],
    ["v0.1.0", "current"],
    ["0.1.0", "current"],
    ["v0.0.9", "ahead"],
  ])("compares the tag %s with the installed 0.1.0: %s", async (tag, state) => {
    const result = await checkRelease(release(tag).deps, "0.1.0");
    expect(result).toEqual({
      state,
      installed: "0.1.0",
      latest: tag.replace(/^v/, ""),
      url: `${RELEASES}/tag/${tag}`,
    });
  });

  it("says when this version is not known", async () => {
    expect((await checkRelease(release("v0.2.0").deps, "0+unknown")).state).toBe("unknown");
  });

  it("takes GitHub's 404 as no release yet", async () => {
    const github = fakeGitHub({ status: 404, body: '{"message": "Not Found"}' });
    expect(await checkRelease(github.deps, "0.1.0")).toEqual({
      state: "unreleased",
      installed: "0.1.0",
      url: RELEASES,
    });
  });

  it.each(["https://example.org/cuadrilla.dmg", `${RELEASES}-elsewhere/tag/v0.2.0`, 7])(
    "gives the Releases page, not %j",
    async (page) => {
      const body = JSON.stringify({ tag_name: "v0.2.0", html_url: page });
      const result = await checkRelease(fakeGitHub({ status: 200, body }).deps, "0.1.0");
      expect(result).toMatchObject({ state: "newer", url: RELEASES });
    },
  );

  it.each<[{ status: number; body?: string } | Error, string]>([
    [{ status: 500, body: "oops" }, "GitHub couldn't answer; try again later"],
    [{ status: 403, body: '{"message": "API rate limit exceeded"}' }, "GitHub couldn't answer; try again later"],
    [{ status: 302 }, "GitHub couldn't answer; try again later"],
    [{ status: 200, body: "<html>not json</html>" }, "GitHub's answer was not understood"],
    [{ status: 200, body: '{"name": "v0.2.0"}' }, "GitHub's answer was not understood"],
    [{ status: 200, body: '{"tag_name": "latest"}' }, "GitHub's answer was not understood"],
    [{ status: 200, body: '[{"tag_name": "v0.2.0"}]' }, "GitHub's answer was not understood"],
    [
      { status: 200, body: `{"tag_name": "v0.2.0", "pad": "${"x".repeat(READ_LIMIT)}"}` },
      `GitHub's answer was not understood: it is larger than ${READ_LIMIT} bytes`,
    ],
    [new Error("The operation was aborted due to timeout"), "GitHub can't be reached"],
  ])("fails with a one-line reason: %j", async (answer, reason) => {
    await expect(checkRelease(fakeGitHub(answer).deps, "0.1.0")).rejects.toThrow(reason);
  });
});

describe("the checker", () => {
  it("keeps the last result and tells its listeners", async () => {
    const checker = new ReleaseChecker(release("v0.3.0").deps, "0.2.0");
    const seen: string[] = [];
    checker.onStatus((status) => seen.push(status.state));
    expect(checker.current).toEqual({ state: "idle" });
    await checker.check();
    expect(seen).toEqual(["checking", "newer"]);
    expect(checker.current).toMatchObject({ state: "newer", latest: "0.3.0" });
  });

  it("asks once for checks that overlap", async () => {
    const github = release("v0.3.0");
    const checker = new ReleaseChecker(github.deps, "0.2.0");
    await Promise.all([checker.check(), checker.check()]);
    expect(github.requests).toHaveLength(1);
    await checker.check();
    expect(github.requests).toHaveLength(2);
  });

  it("turns a failure into an error state", async () => {
    const checker = new ReleaseChecker(fakeGitHub(new Error("offline")).deps, "0.2.0");
    expect(await checker.check()).toEqual({
      state: "error",
      error: "GitHub can't be reached",
    });
  });
});

describe("around the check", () => {
  it("asks at launch only in the packaged app, unless turned off", () => {
    expect(checksAtLaunch({}, true)).toBe(true);
    expect(checksAtLaunch({}, false)).toBe(false);
    expect(checksAtLaunch({ OPENFLEET_UPDATE_CHECK: "off" }, true)).toBe(false);
  });

  it("opens only the project's Releases", () => {
    expect(isReleasePage(RELEASES)).toBe(true);
    expect(isReleasePage(`${RELEASES}/tag/v0.2.0`)).toBe(true);
    expect(isReleasePage(`${RELEASES}-elsewhere`)).toBe(false);
    expect(isReleasePage("https://example.org/")).toBe(false);
    expect(isReleasePage(undefined)).toBe(false);
  });

  it("says what the menu's check found", () => {
    const url = `${RELEASES}/tag/v0.3.0`;
    expect(
      describeRelease({ state: "newer", installed: "0.2.0", latest: "0.3.0", url }),
    ).toEqual({ message: "cuadrilla 0.3.0 is out (you have 0.2.0).", url });
    expect(
      describeRelease({ state: "current", installed: "0.2.0", latest: "0.2.0", url }),
    ).toEqual({ message: "cuadrilla 0.2.0 is the latest release.", url: null });
    expect(describeRelease({ state: "unreleased", installed: "0.2.0", url: RELEASES })).toEqual({
      message: "cuadrilla has no release yet.",
      url: null,
    });
    expect(describeRelease({ state: "error", error: "could not reach GitHub: offline" })).toEqual({
      message: "Could not check for updates: could not reach GitHub: offline.",
      url: null,
    });
  });
});
