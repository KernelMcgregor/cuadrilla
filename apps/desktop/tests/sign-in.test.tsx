// @vitest-environment jsdom

import { ForgeAuthError, tokenFromCli } from "@openfleet/forge";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DeviceCode, SignInResult, SignInTarget } from "../src/main/forgeSignIn";
import type { OpenfleetApi } from "../src/preload";
import { ForgeProblem, signInTarget } from "../src/renderer/forge/SignIn";

/** The message tokenFromCli throws when the CLI answers with `code`. */
async function authMessage(forge: "github" | "gitlab", code: number | null, hostname?: string) {
  const error = await tokenFromCli(forge, {
    ...(hostname && { hostname }),
    run: async () => ({ code, stdout: "", stderr: "" }),
  }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ForgeAuthError);
  return (error as Error).message;
}

describe("which problems offer a sign-in", () => {
  it("those of a CLI that is installed but signed out, for the host it names", async () => {
    expect(signInTarget(await authMessage("github", 1))).toEqual({ forge: "github", host: "github.com" });
    expect(signInTarget(await authMessage("gitlab", 1, "gitlab.example.org"))).toEqual({
      forge: "gitlab",
      host: "gitlab.example.org",
    });
    expect(signInTarget("GitHub no longer accepts your sign-in. Sign in again with `gh auth login`.")).toEqual({
      forge: "github",
      host: "github.com",
    });
  });

  it("not a missing CLI, nor any other problem", async () => {
    expect(signInTarget(await authMessage("github", null))).toBeNull();
    expect(signInTarget("No Linear API key. Create a personal API key in Linear's settings.")).toBeNull();
    expect(signInTarget("Couldn't read the pull requests from github.com.")).toBeNull();
    expect(signInTarget("Run `gh auth refresh --scopes project` to read the project's status.")).toBeNull();
  });
});

const SIGNED_OUT = "No github token for github.com from gh. Sign in with `gh auth login --hostname github.com`.";

let finish: (result: SignInResult) => void;
let tellCode: (code: DeviceCode) => void;
let forge: OpenfleetApi["forge"] & { signIn: ReturnType<typeof vi.fn> };

beforeEach(() => {
  forge = {
    signIn: vi.fn(
      (_target: SignInTarget, onCode: (code: DeviceCode) => void) =>
        new Promise<SignInResult>((resolve) => {
          finish = resolve;
          tellCode = onCode;
        }),
    ),
    openPage: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
  };
  window.openfleet = { forge } as unknown as OpenfleetApi;
});

afterEach(cleanup);

describe("Sign in to GitHub", () => {
  it("shows the one-time code, opens the host's page, and reads again once signed in", async () => {
    const onSignedIn = vi.fn();
    render(<ForgeProblem className="notice" message={SIGNED_OUT} onSignedIn={onSignedIn} />);
    expect(screen.getByText(SIGNED_OUT)).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Sign in to GitHub" }));
    expect(forge.signIn).toHaveBeenCalledWith({ forge: "github", host: "github.com" }, expect.any(Function));
    expect(screen.getByRole("status").textContent).toContain("Starting the sign-in…");

    act(() => tellCode({ code: "7F41-8E01", url: "https://github.com/login/device" }));
    expect(screen.getByText("7F41-8E01")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Open GitHub" }));
    expect(forge.openPage).toHaveBeenCalled();

    await act(async () => finish({ ok: true }));
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says why a sign-in failed, and offers it again", async () => {
    render(<ForgeProblem className="notice" message={SIGNED_OUT} onSignedIn={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Sign in to GitHub" }));

    await act(async () => finish({ ok: false, error: "Signing in to GitHub didn't finish." }));

    expect(screen.getByText("Signing in to GitHub didn't finish.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in to GitHub" })).toBeTruthy();
  });

  it("cancels: the CLI stops, and its end shows nothing", async () => {
    const onSignedIn = vi.fn();
    render(<ForgeProblem className="notice" message={SIGNED_OUT} onSignedIn={onSignedIn} />);
    await userEvent.click(screen.getByRole("button", { name: "Sign in to GitHub" }));

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => finish({ ok: false, error: "Signing in to GitHub didn't finish." }));

    expect(forge.cancel).toHaveBeenCalled();
    expect(screen.queryByText("Signing in to GitHub didn't finish.")).toBeNull();
    expect(screen.getByText(SIGNED_OUT)).toBeTruthy();
  });

  it("stops the sign-in when the panel closes", async () => {
    const { unmount } = render(<ForgeProblem className="notice" message={SIGNED_OUT} onSignedIn={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Sign in to GitHub" }));

    unmount();

    expect(forge.cancel).toHaveBeenCalled();
  });

  it("is only the problem when it isn't about signing in", () => {
    render(<ForgeProblem className="notice" message="Couldn't read the pull requests." onSignedIn={() => {}} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Couldn't read the pull requests.")).toBeTruthy();
  });
});
