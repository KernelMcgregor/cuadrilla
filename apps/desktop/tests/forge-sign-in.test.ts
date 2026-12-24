import { describe, expect, it } from "vitest";

import {
  deviceCode,
  isSignInTarget,
  SIGN_IN_TIMEOUT_MS,
  signInCommand,
  SignIns,
  type SignInProcess,
} from "../src/main/forgeSignIn";

// What the CLIs print when run without a terminal, as gh 2.108.0 and glab 1.141.0 do.
const GH_OUTPUT =
  "! One-time code (ABCD-1234) copied to clipboard\n" +
  "Open this URL to continue in your web browser: https://github.com/login/device\n";
const GLAB_OUTPUT =
  "- Signing into gitlab.com\n\nFirst copy your one-time code: WXYZ5678\n" +
  "Then open this URL on any device to authorize: https://gitlab.com/oauth/device\n\n" +
  "Waiting for authorization...\n";

/** A CLI that prints and exits when the test says, and the commands started. */
function fakeCli() {
  const started: { command: string; args: string[] }[] = [];
  let print: (text: string) => void = () => {};
  let exit: (code: number | null) => void = () => {};
  let killed = 0;
  const start = (command: string, args: string[]): SignInProcess => {
    started.push({ command, args });
    return {
      onOutput: (callback) => (print = callback),
      onExit: (callback) => (exit = callback),
      kill: () => {
        killed += 1;
        exit(1);
      },
    };
  };
  const timers: (() => void)[] = [];
  const later = (ms: number, work: () => void) => {
    expect(ms).toBe(SIGN_IN_TIMEOUT_MS);
    timers.push(work);
    return () => timers.splice(timers.indexOf(work), 1);
  };
  return {
    signIns: new SignIns(start, later),
    started,
    print: (text: string) => print(text),
    exit: (code: number | null) => exit(code),
    killed: () => killed,
    timers,
  };
}

describe("the sign-in command", () => {
  it("is the device-code flow of gh or glab for the host, with no prompt", () => {
    expect(signInCommand({ forge: "github", host: "github.com" })).toEqual({
      command: "gh",
      args: ["auth", "login", "--web", "--hostname", "github.com"],
    });
    expect(signInCommand({ forge: "gitlab", host: "gitlab.example.org" })).toEqual({
      command: "glab",
      args: ["auth", "login", "--device", "--hostname", "gitlab.example.org", "--git-protocol", "https"],
    });
  });

  it("takes only a known forge and a plain hostname from the page", () => {
    expect(isSignInTarget({ forge: "github", host: "github.com" })).toBe(true);
    expect(isSignInTarget({ forge: "gitlab", host: "gitlab.example.org" })).toBe(true);
    for (const bad of [
      { forge: "github", host: "--with-token" },
      { forge: "github", host: "github.com evil" },
      { forge: "github", host: "" },
      { forge: "bitbucket", host: "bitbucket.org" },
      { forge: "github" },
      "github.com",
      null,
    ]) {
      expect(isSignInTarget(bad)).toBe(false);
    }
  });
});

describe("the device code", () => {
  it("is read from what gh and glab print", () => {
    expect(deviceCode(GH_OUTPUT, "github.com")).toEqual({
      code: "ABCD-1234",
      url: "https://github.com/login/device",
    });
    expect(deviceCode(GLAB_OUTPUT, "gitlab.com")).toEqual({
      code: "WXYZ5678",
      url: "https://gitlab.com/oauth/device",
    });
    expect(deviceCode("! First copy your one-time code: AB12-CD34\nhttps://github.com/login/device", "github.com"))
      .toEqual({ code: "AB12-CD34", url: "https://github.com/login/device" });
  });

  it("waits for both, and takes no page on another host", () => {
    expect(deviceCode("! One-time code (ABCD-1234) copied to clipboard\n", "github.com")).toBeNull();
    expect(deviceCode(GH_OUTPUT, "github.example.com")).toBeNull();
  });
});

describe("signing in", () => {
  it("tells the code as soon as it shows, then succeeds when the CLI does", async () => {
    const cli = fakeCli();
    const codes: unknown[] = [];

    const done = cli.signIns.signIn({ forge: "github", host: "github.com" }, (c) => codes.push(c));
    cli.print("! One-time code (ABCD-1234) copied ");
    expect(codes).toEqual([]);
    cli.print("to clipboard\nOpen this URL to continue in your web browser: https://github.com/login/device\n");
    expect(codes).toEqual([{ code: "ABCD-1234", url: "https://github.com/login/device" }]);
    expect(cli.signIns.page()).toBe("https://github.com/login/device");
    cli.print("✓ Logged in as someone\n");
    cli.exit(0);

    expect(await done).toEqual({ ok: true });
    expect(codes).toHaveLength(1);
    expect(cli.signIns.page()).toBeNull();
    expect(cli.timers).toEqual([]);
  });

  it("fails without the CLI's output, which may hold a token", async () => {
    const cli = fakeCli();

    const done = cli.signIns.signIn({ forge: "gitlab", host: "gitlab.com" }, () => {});
    cli.print("error: secret-ish output\n");
    cli.exit(1);

    const result = await done;
    expect(result).toEqual({
      ok: false,
      error: "Signing in to GitLab didn't finish. Try again, or run `glab auth login` in a terminal.",
    });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("says so when the CLI can't be started", async () => {
    const cli = fakeCli();

    const done = cli.signIns.signIn({ forge: "github", host: "github.com" }, () => {});
    cli.exit(null);

    expect(await done).toEqual({
      ok: false,
      error: "gh couldn't be started, so signing in to GitHub isn't possible here.",
    });
  });

  it("stops a sign-in that waits past the code's life, or is cancelled, or replaced", async () => {
    const cli = fakeCli();
    const first = cli.signIns.signIn({ forge: "github", host: "github.com" }, () => {});
    cli.timers[0]?.();
    expect((await first).ok).toBe(false);
    expect(cli.killed()).toBe(1);

    const second = cli.signIns.signIn({ forge: "github", host: "github.com" }, () => {});
    cli.signIns.cancel();
    expect((await second).ok).toBe(false);

    const third = cli.signIns.signIn({ forge: "github", host: "github.com" }, () => {});
    const fourth = cli.signIns.signIn({ forge: "github", host: "github.com" }, () => {});
    expect((await third).ok).toBe(false);
    cli.exit(0);
    expect(await fourth).toEqual({ ok: true });
    expect(cli.started).toHaveLength(4);
  });
});
