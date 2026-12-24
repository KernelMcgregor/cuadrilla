import { describe, expect, it, vi } from "vitest";

import { EXTRA_DIRS, loginShellPath, mergedPath, type RunShell } from "../src/main/shellPath";

const marked = (path: string) => `welcome banner\n__CUADRILLA_PATH__${path}__CUADRILLA_PATH__\n`;

describe("loginShellPath", () => {
  it("asks the user's login shell for its PATH and reads it between the markers", async () => {
    const run = vi.fn<RunShell>(async () => marked("/opt/homebrew/bin:/Users/me/.local/bin:/usr/bin"));

    const path = await loginShellPath({ SHELL: "/bin/zsh" }, "darwin", run);

    expect(path).toEqual(["/opt/homebrew/bin", "/Users/me/.local/bin", "/usr/bin"]);
    expect(run).toHaveBeenCalledWith("/bin/zsh", ["-ilc", expect.stringContaining('"$PATH"')]);
  });

  it("uses zsh, macOS's default shell, when SHELL is not set", async () => {
    const run = vi.fn<RunShell>(async () => marked("/usr/bin"));

    await loginShellPath({}, "darwin", run);

    expect(run.mock.calls[0]?.[0]).toBe("/bin/zsh");
  });

  it("gives nothing when the shell fails, times out or prints no markers", async () => {
    expect(await loginShellPath({}, "darwin", async () => Promise.reject(new Error("t")))).toEqual(
      [],
    );
    expect(await loginShellPath({}, "darwin", async () => "no markers here")).toEqual([]);
  });

  it("asks no shell on Windows", async () => {
    const run = vi.fn<RunShell>(async () => marked("C:\\x"));

    expect(await loginShellPath({}, "win32", run)).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("mergedPath", () => {
  it("puts the shell's folders first, then the app's own, then Homebrew's, each once", () => {
    const path = mergedPath(
      ["/opt/homebrew/bin", "/Users/me/.local/bin", "/usr/bin"],
      "/usr/bin:/bin:/usr/sbin:/sbin",
      "darwin",
    );

    expect(path.split(":")).toEqual([
      "/opt/homebrew/bin",
      "/Users/me/.local/bin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
      ...EXTRA_DIRS.filter((dir) => dir !== "/opt/homebrew/bin"),
    ]);
  });

  it("still finds Homebrew's programs when the shell gave nothing", () => {
    expect(mergedPath([], "/usr/bin:/bin", "darwin").split(":")).toEqual([
      "/usr/bin",
      "/bin",
      ...EXTRA_DIRS,
    ]);
  });

  it("puts the bundled programs last, so the user's own gh and glab win", () => {
    const path = mergedPath(["/opt/homebrew/bin"], "/usr/bin", "darwin", ["/App/Resources/forge/bin"]);

    expect(path.split(":")[0]).toBe("/opt/homebrew/bin");
    expect(path.split(":").at(-1)).toBe("/App/Resources/forge/bin");
  });

  it("leaves Windows' PATH as it is", () => {
    expect(mergedPath(["x"], "C:\\Windows", "win32")).toBe("C:\\Windows");
  });
});
