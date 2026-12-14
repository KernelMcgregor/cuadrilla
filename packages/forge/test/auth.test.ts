import { describe, expect, it } from "vitest";

import { type CommandRunner, ForgeAuthError, tokenFromCli } from "../src/auth.js";

const SECRET = "ghp_placeholderSecretValue123";

function runner(result: Awaited<ReturnType<CommandRunner>>, calls: string[][] = []): CommandRunner {
  return async (command, args) => {
    calls.push([command, ...args]);
    return result;
  };
}

describe("tokenFromCli", () => {
  it("reads the GitHub token from gh auth token", async () => {
    const calls: string[][] = [];
    const token = await tokenFromCli("github", {
      run: runner({ code: 0, stdout: `${SECRET}\n`, stderr: "" }, calls),
    });
    expect(token).toBe(SECRET);
    expect(calls).toEqual([["gh", "auth", "token", "--hostname", "github.com"]]);
  });

  it("reads the GitLab token from glab's config for the host", async () => {
    const calls: string[][] = [];
    const token = await tokenFromCli("gitlab", {
      hostname: "gitlab.example.com",
      run: runner({ code: 0, stdout: "glpat-placeholder\n", stderr: "" }, calls),
    });
    expect(token).toBe("glpat-placeholder");
    expect(calls).toEqual([["glab", "config", "get", "token", "--host", "gitlab.example.com"]]);
  });

  it("says how to sign in when the CLI is not installed", async () => {
    const error = await tokenFromCli("github", { run: runner({ code: null, stdout: "", stderr: "" }) }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ForgeAuthError);
    expect((error as Error).message).toMatch(/gh is not installed/);
  });

  it("fails on an empty token", async () => {
    await expect(
      tokenFromCli("gitlab", { run: runner({ code: 0, stdout: "  \n", stderr: "" }) }),
    ).rejects.toThrow(/glab auth login/);
  });

  it("never puts the CLI's output in the error", async () => {
    const error = (await tokenFromCli("github", {
      run: runner({ code: 1, stdout: SECRET, stderr: `bad state near ${SECRET}` }),
    }).catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(ForgeAuthError);
    expect(error.message).toMatch(/gh auth login/);
    expect(error.message).not.toContain(SECRET);
    expect(JSON.stringify(error)).not.toContain(SECRET);
    expect(String(error.stack)).not.toContain(SECRET);
  });
});
