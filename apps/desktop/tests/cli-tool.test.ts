import { describe, expect, it } from "vitest";

import {
  adminScript,
  type CliToolDeps,
  describeCliTool,
  installCliTool,
  LINK,
  shellQuote,
} from "../src/main/cliTool";

const CLI = "/Users/dev/Library/Application Support/cuadrilla/venv/bin/cuadrilla";

/** A file system of links and files; `writable` false: linking needs an administrator. */
function fakeMachine(
  options: {
    writable?: boolean;
    admin?: "yes" | "cancel" | "fail";
    there?: { kind: "link"; target: string } | { kind: "other" };
    cli?: boolean;
  } = {},
) {
  const { writable = true, admin = "yes", there, cli = true } = options;
  const entries = new Map<string, { kind: "link"; target: string } | { kind: "other" }>();
  if (there) entries.set(LINK, there);
  const commands: string[] = [];
  const deps: CliToolDeps = {
    inspect: async (path) => entries.get(path) ?? null,
    exists: async (path) => path === CLI && cli,
    link: async (target, path) => {
      if (!writable) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      entries.set(path, { kind: "link", target });
    },
    asAdmin: async (command) => {
      commands.push(command);
      if (admin === "fail") throw new Error("execution error: ln: File exists (1)");
      if (admin === "cancel") return false;
      entries.set(LINK, { kind: "link", target: CLI });
      return true;
    },
  };
  return { deps, entries, commands };
}

describe("Install Command Line Tool", () => {
  it("links /usr/local/bin/cuadrilla to the app's command", async () => {
    const machine = fakeMachine();
    expect(await installCliTool(machine.deps, CLI)).toEqual({
      state: "installed",
      link: "/usr/local/bin/cuadrilla",
      target: CLI,
    });
    expect(machine.entries.get(LINK)).toEqual({ kind: "link", target: CLI });
    expect(machine.commands).toEqual([]);
  });

  it("says when the link is already there", async () => {
    const machine = fakeMachine({ there: { kind: "link", target: CLI } });
    expect((await installCliTool(machine.deps, CLI)).state).toBe("already");
  });

  it.each([
    [{ kind: "link" as const, target: "/opt/homebrew/bin/cuadrilla" }, "a link to /opt/homebrew/bin/cuadrilla"],
    [{ kind: "other" as const }, "a file"],
  ])("never replaces something else: %j", async (there, what) => {
    const machine = fakeMachine({ there });
    expect(await installCliTool(machine.deps, CLI)).toEqual({
      state: "refused",
      message: `/usr/local/bin/cuadrilla is already ${what}. Remove it first, then try again.`,
    });
    expect(machine.entries.get(LINK)).toEqual(there);
  });

  it("asks for an administrator where the folder isn't writable, with the paths quoted", async () => {
    const machine = fakeMachine({ writable: false });
    expect((await installCliTool(machine.deps, CLI)).state).toBe("installed");
    expect(machine.commands).toEqual([
      `mkdir -p '/usr/local/bin' && ln -s '${CLI}' '/usr/local/bin/cuadrilla'`,
    ]);
  });

  it("installs nothing when the password prompt is cancelled", async () => {
    const machine = fakeMachine({ writable: false, admin: "cancel" });
    expect(await installCliTool(machine.deps, CLI)).toEqual({ state: "cancelled" });
    expect(machine.entries.has(LINK)).toBe(false);
  });

  it("says why the administrator's command failed", async () => {
    const machine = fakeMachine({ writable: false, admin: "fail" });
    expect(await installCliTool(machine.deps, CLI)).toEqual({
      state: "refused",
      message: "Could not link /usr/local/bin/cuadrilla: execution error: ln: File exists (1)",
    });
  });

  it("waits for the service's setup", async () => {
    const machine = fakeMachine({ cli: false });
    const result = await installCliTool(machine.deps, CLI);
    expect(result.state).toBe("refused");
    expect(describeCliTool(result)).toContain("isn't set up yet");
    expect(machine.entries.has(LINK)).toBe(false);
  });

  it("says what it did", () => {
    expect(describeCliTool({ state: "installed", link: LINK, target: CLI })).toBe(
      "Installed: /usr/local/bin/cuadrilla runs the cuadrilla command of this app.",
    );
    expect(describeCliTool({ state: "cancelled" })).toBe("Nothing was installed.");
  });
});

describe("quoting", () => {
  it("quotes a word for the shell, quotes included", () => {
    expect(shellQuote("/Users/dev/it's here")).toBe(`'/Users/dev/it'\\''s here'`);
  });

  it("puts the command into AppleScript's string with its quotes and backslashes escaped", () => {
    expect(adminScript(`ln -s 'a "b"' 'c\\d'`)).toBe(
      `do shell script "ln -s 'a \\"b\\"' 'c\\\\d'" with administrator privileges`,
    );
  });
});
