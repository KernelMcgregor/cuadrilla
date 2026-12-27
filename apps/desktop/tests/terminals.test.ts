import { describe, expect, it } from "vitest";

import {
  agentGone,
  CLOSE_GRACE_MS,
  findAgent,
  GROUP_POLL_MS,
  OscWatcher,
  SCROLLBACK_LIMIT,
  programName,
  underHome,
  type AgentInfo,
  type Pty,
  type RunCommand,
  type SpawnOptions,
  type TakeoverDriver,
  type TerminalDeps,
  type TerminalInfo,
  TerminalManager,
  WORKTREE_POLL_MS,
  WORKTREE_WAIT_MS,
} from "../src/main/terminals";

class FakePty implements Pty {
  pid = 4242;
  process = "zsh";
  written: string[] = [];
  sizes: [number, number][] = [];
  signals: string[] = [];
  private data: ((chunk: string) => void)[] = [];
  private exit: ((event: { exitCode: number }) => void)[] = [];

  constructor(
    readonly file: string,
    readonly args: string[],
    readonly options: SpawnOptions,
  ) {}

  onData(listener: (chunk: string) => void) {
    this.data.push(listener);
  }
  onExit(listener: (event: { exitCode: number }) => void) {
    this.exit.push(listener);
  }
  write(data: string) {
    this.written.push(data);
  }
  resize(cols: number, rows: number) {
    this.sizes.push([cols, rows]);
  }
  get killed() {
    return this.signals.length > 0;
  }
  kill(signal?: string) {
    this.signals.push(signal ?? "SIGHUP");
  }
  emit(chunk: string) {
    for (const listener of this.data) listener(chunk);
  }
  end(exitCode: number) {
    for (const listener of this.exit) listener({ exitCode });
  }
}

const AGENTS: Record<string, AgentInfo> = {
  "fix-login-3f2a": {
    id: "fix-login-3f2a",
    name: "fix login",
    cwd: "/work/my-app/.orch/worktrees/fix-login-3f2a",
  },
  "no-dir-1a2b": { id: "no-dir-1a2b", name: "gone", cwd: "/nowhere" },
};

function setup(env: Record<string, string> = { SHELL: "/bin/zsh", HOME: "/home/dev" }) {
  const ptys: FakePty[] = [];
  const data: [string, string][] = [];
  const changes: TerminalInfo[][] = [];
  // Timers that run only when the test lets the time pass.
  const timers: { ms: number; done: () => void }[] = [];
  // What runs in the foreground of the shell; null at its prompt.
  const program = { command: null as string | null, asked: 0, fails: false };
  // What a run command started, once its shell has ended.
  const group = { alive: false, signals: [] as string[] };
  // Worktrees agentd has not made yet.
  const missing = new Set<string>();
  const deps: TerminalDeps = {
    spawn: (file, args, options) => {
      const pty = new FakePty(file, args, options);
      pty.pid += ptys.length;
      ptys.push(pty);
      return pty;
    },
    isDirectory: (path) => path !== "/nowhere" && !missing.has(path),
    foreground: async () => {
      program.asked++;
      if (program.fails) throw new Error("spawn ps ENOENT");
      return program.command;
    },
    groupAlive: () => group.alive,
    killGroup: (pid, signal) => {
      group.signals.push(signal);
      ptys.filter((pty) => pty.pid === pid).forEach((pty) => pty.kill(signal));
    },
    wait: (ms) => new Promise<void>((done) => timers.push({ ms, done })),
    env,
    platform: "darwin",
  };
  const driver = new FakeDriver();
  const manager = new TerminalManager(deps, (id) => AGENTS[id] ?? null, driver, {
    data: (id, chunk) => data.push([id, chunk]),
    changed: (list) => changes.push(list),
  });
  const elapse = async () => {
    for (const timer of timers.splice(0)) timer.done();
    await settled();
  };
  return { manager, ptys, data, changes, driver, timers, elapse, missing, program, group };
}

/** agentd's take-over and hand-back as the manager sees them. */
class FakeDriver implements TakeoverDriver {
  calls: string[] = [];
  refusal: string | null = null;
  handBackFails = false;
  cwd = AGENTS["fix-login-3f2a"].cwd!;
  chat: Record<string, string> | null = { PORT: "20000", ORCH_CHAT: "fix-login-3f2a" };

  async environment() {
    if (this.chat === null) throw new Error("agentd is not reachable");
    return this.chat;
  }

  /** The project's confirmed commands; null: none yet. */
  commands: RunCommand[] | null = null;

  async runCommands(_agentId: string, name?: string) {
    if (this.commands === null) throw new Error("Confirm the project's run commands first.");
    return this.commands.filter((each) => name === undefined || each.name === name);
  }

  async takeOver(agentId: string) {
    this.calls.push(`takeover ${agentId}`);
    if (this.refusal) throw new Error(this.refusal);
    return { argv: ["claude", "--resume", "s-1"], cwd: this.cwd };
  }

  async handBack(agentId: string) {
    this.calls.push(`handback ${agentId}`);
    if (this.handBackFails) throw new Error("agentd is not reachable");
  }
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("TerminalManager", () => {
  it("opens the user's shell in the agent's worktree", async () => {
    const { manager, ptys, changes } = setup({
      SHELL: "/bin/zsh",
      HOME: "/home/dev",
      ELECTRON_RUN_AS_NODE: "1",
      ORCH_HOME: "/tmp/home",
    });

    const opened = await manager.open("fix-login-3f2a");

    expect(opened).toMatchObject({ agentId: "fix-login-3f2a", title: "zsh", exited: false });
    const [pty] = ptys;
    expect(pty.file).toBe("/bin/zsh");
    expect(pty.options.cwd).toBe(AGENTS["fix-login-3f2a"].cwd);
    expect(pty.options.env).toMatchObject({ TERM: "xterm-256color", ORCH_HOME: "/tmp/home" });
    expect(pty.options.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(changes.at(-1)).toEqual([opened]);
  });

  it("opens another shell beside the first when asked, and Open terminal shows the newest", async () => {
    const { manager, ptys } = setup();
    const first = await manager.open("fix-login-3f2a");
    const second = await manager.open("fix-login-3f2a", true);

    expect(second.id).not.toBe(first.id);
    expect(manager.list().map(({ id }) => id)).toEqual([first.id, second.id]);
    expect((await manager.open("fix-login-3f2a")).id).toBe(second.id);
    expect(ptys).toHaveLength(2);

    // One that ended stays beside a new one, with its output, until it is closed or opened again.
    ptys[0].end(0);
    const third = await manager.open("fix-login-3f2a", true);
    expect(manager.list().map(({ id }) => id)).toEqual([first.id, second.id, third.id]);
  });

  it("names a shell by the program that runs in it, and by itself at its prompt", async () => {
    const { manager, ptys, elapse, program } = setup();
    const { id } = await manager.open("fix-login-3f2a");
    program.command = "node /opt/homebrew/bin/pnpm dev";
    manager.write(id, "pnpm dev\r");
    ptys[0].emit("> vite\r\n");
    await elapse();
    expect(manager.list()[0]).toMatchObject({ title: "pnpm dev", busy: true });

    // More output of the same program is not worth another look.
    ptys[0].emit("hmr update\r\n");
    await elapse();
    expect(program.asked).toBe(1);

    program.command = null;
    manager.write(id, "\x03");
    ptys[0].emit("$ ");
    await elapse();
    expect(manager.list()[0]).toMatchObject({ title: "zsh", busy: false });
  });

  it("looks again when the program ends by itself", async () => {
    const { manager, ptys, elapse, program } = setup();
    const { id } = await manager.open("fix-login-3f2a");
    program.command = "sleep 5";
    ptys[0].process = "sleep";
    manager.write(id, "sleep 5\r");
    ptys[0].emit("\r\n");
    await elapse();
    program.command = null;
    ptys[0].process = "zsh";
    ptys[0].emit("$ ");
    await elapse();
    expect(manager.list()[0]).toMatchObject({ title: "zsh", busy: false });
  });

  it("keeps a shell's name when its program can't be read, and names one by its short name", async () => {
    const { manager, ptys, elapse, program } = setup();
    const { id } = await manager.open("fix-login-3f2a");
    program.fails = true;
    manager.write(id, "x\r");
    ptys[0].emit("x\r\n");
    await elapse();
    expect(manager.list()[0]).toMatchObject({ title: "zsh", busy: false });

    // The first program of a pipeline has ended: its command is gone, the pipeline is not.
    program.fails = false;
    program.command = "";
    ptys[0].process = "less";
    ptys[0].emit(":");
    await elapse();
    expect(manager.list()[0]).toMatchObject({ title: "less", busy: true });
  });

  it("names a command as its user typed it", () => {
    expect(programName("node /opt/homebrew/bin/pnpm dev")).toBe("pnpm dev");
    expect(programName("/bin/sh /usr/local/bin/pnpm dev")).toBe("pnpm dev");
    expect(programName("/usr/bin/python3")).toBe("python3");
    expect(programName("node server.js --port 3000")).toBe("node server.js");
    expect(programName("psql postgres://me:pass@db/app")).toBe("psql");
    expect(programName("npm run test unit slow")).toBe("npm run test");
    expect(programName("-zsh")).toBe("zsh");
  });

  it("shows a directory in the home as ~", async () => {
    expect(underHome("/home/dev/src/my-app", "/home/dev")).toBe("~/src/my-app");
    expect(underHome("/home/dev", "/home/dev")).toBe("~");
    expect(underHome("/home/developer/x", "/home/dev")).toBe("/home/developer/x");
    expect(underHome("/work/my-app", undefined)).toBe("/work/my-app");
  });

  it("gives the shell and the take-over the chat's ports", async () => {
    const { manager, ptys } = setup({ SHELL: "/bin/zsh", PORT: "8787" });

    await manager.open("fix-login-3f2a");
    await manager.takeOver("fix-login-3f2a");

    for (const pty of ptys) {
      expect(pty.options.env).toMatchObject({ PORT: "20000", ORCH_CHAT: "fix-login-3f2a" });
    }
    expect(ptys).toHaveLength(2);
  });

  it("opens the shell without ports when agentd cannot give them", async () => {
    const { manager, ptys, driver } = setup();
    driver.chat = null;

    await manager.open("fix-login-3f2a");

    expect(ptys[0].options.env.PORT).toBeUndefined();
  });

  it("falls back to the platform's shell", async () => {
    const { manager, ptys } = setup({ HOME: "/home/dev" });
    await manager.open("fix-login-3f2a");
    expect(ptys[0].file).toBe("/bin/zsh");
  });

  it("gives back the agent's live terminal instead of a second one", async () => {
    const { manager, ptys } = setup();
    const first = await manager.open("fix-login-3f2a");
    expect((await manager.open("fix-login-3f2a")).id).toBe(first.id);
    expect(ptys).toHaveLength(1);
  });

  it("refuses an unknown agent at once", async () => {
    const { manager, ptys, timers } = setup();
    await expect(manager.open("nobody")).rejects.toThrow("no agent nobody");
    expect(timers).toHaveLength(0);
    expect(ptys).toHaveLength(0);
  });

  it("waits for a worktree that is still being made, then opens the shell in it", async () => {
    const { manager, ptys, timers, elapse, missing } = setup();
    const cwd = AGENTS["fix-login-3f2a"].cwd!;
    missing.add(cwd);

    const opening = manager.open("fix-login-3f2a");
    await settled();
    expect(timers.map((timer) => timer.ms)).toEqual([WORKTREE_POLL_MS]);
    expect(ptys).toHaveLength(0);

    missing.delete(cwd);
    await elapse();
    expect(await opening).toMatchObject({ agentId: "fix-login-3f2a", exited: false });
    expect(ptys).toHaveLength(1);
    expect(ptys[0].options.cwd).toBe(cwd);
  });

  it("gives two opens during the wait one shell", async () => {
    const { manager, ptys, elapse, missing } = setup();
    const cwd = AGENTS["fix-login-3f2a"].cwd!;
    missing.add(cwd);

    const first = manager.open("fix-login-3f2a");
    const second = manager.open("fix-login-3f2a");
    await settled();
    missing.delete(cwd);
    await elapse();

    expect((await first).id).toBe((await second).id);
    expect(ptys).toHaveLength(1);
  });

  it("refuses a worktree that is not there by the end of the wait", async () => {
    const { manager, ptys, timers, elapse } = setup();
    const refused = expect(manager.open("no-dir-1a2b")).rejects.toThrow(
      "/nowhere is not a directory yet: its worktree may still be being created",
    );
    let waited = 0;
    await settled();
    while (timers.length > 0) {
      waited += timers.reduce((sum, timer) => sum + timer.ms, 0);
      await elapse();
    }
    await refused;
    expect(waited).toBe(WORKTREE_WAIT_MS);
    expect(ptys).toHaveLength(0);
  });

  it("passes input and sizes to the shell, and pushes its output", async () => {
    const { manager, ptys, data } = setup();
    const { id } = await manager.open("fix-login-3f2a");

    manager.write(id, "pwd\r");
    manager.resize(id, 120, 40);
    ptys[0].emit("/work/my-app\r\n");

    expect(ptys[0].written).toEqual(["pwd\r"]);
    expect(ptys[0].sizes).toEqual([[120, 40]]);
    expect(data).toEqual([[id, "/work/my-app\r\n"]]);
  });

  it("keeps the latest output for a renderer that comes back", async () => {
    const { manager, ptys } = setup();
    const { id } = await manager.open("fix-login-3f2a");
    ptys[0].emit("a".repeat(SCROLLBACK_LIMIT));
    ptys[0].emit("tail");

    const scrollback = manager.attach(id);

    expect(scrollback).toHaveLength(SCROLLBACK_LIMIT);
    expect(scrollback.endsWith("tail")).toBe(true);
  });

  it("drops whole lines when the output outgrows the limit", async () => {
    const { manager, ptys } = setup();
    const { id } = await manager.open("fix-login-3f2a");
    ptys[0].emit("\x1b[31m" + "a".repeat(SCROLLBACK_LIMIT) + "\x1b[0m\r\n");
    ptys[0].emit("next line\r\n");

    expect(manager.attach(id)).toBe("next line\r\n");
  });

  it("starts a replay without newlines at an escape sequence, not inside one", async () => {
    const { manager, ptys } = setup();
    const { id } = await manager.open("fix-login-3f2a");
    ptys[0].emit("\x1b[2J" + "a".repeat(SCROLLBACK_LIMIT));
    ptys[0].emit("\x1b[Hredrawn");

    expect(manager.attach(id)).toBe("\x1b[Hredrawn");
  });

  it("raises attention on a notification and clears it once seen", async () => {
    const { manager, ptys } = setup();
    const { id } = await manager.open("fix-login-3f2a");

    ptys[0].emit("done\x1b]9;Build finished\x07");
    expect(manager.list()[0].attention).toBe("Build finished");

    manager.seen(id);
    expect(manager.list()[0].attention).toBeNull();
  });

  it("records the shell's exit, starts anew on the next open, and closes", async () => {
    const { manager, ptys } = setup();
    const first = await manager.open("fix-login-3f2a");
    ptys[0].end(130);
    expect(manager.list()).toEqual([{ ...first, exited: true, exitCode: 130 }]);

    const second = await manager.open("fix-login-3f2a");
    expect(second.id).not.toBe(first.id);
    expect(manager.list().map((t) => t.id)).toEqual([second.id]);

    manager.close(second.id);
    expect(ptys[1].killed).toBe(true);
    expect(manager.list()).toEqual([]);
  });

  it("kills every shell when the app quits", async () => {
    const { manager, ptys } = setup();
    await manager.open("fix-login-3f2a");
    manager.closeAll();
    expect(ptys[0].killed).toBe(true);
    expect(manager.list()).toEqual([]);
  });

  it("ignores calls for a terminal that is gone", () => {
    const { manager } = setup();
    expect(() => manager.write("t-9", "x")).not.toThrow();
    expect(manager.attach("t-9")).toBe("");
  });
});

describe("TerminalManager take-over", () => {
  it("pauses the agent, then runs its attach command in its worktree", async () => {
    const { manager, ptys, driver } = setup();

    const taken = await manager.takeOver("fix-login-3f2a");

    expect(driver.calls).toEqual(["takeover fix-login-3f2a"]);
    expect(taken).toMatchObject({ kind: "takeover", title: "fix login (take-over)", exited: false });
    expect(ptys[0].file).toBe("claude");
    expect(ptys[0].args).toEqual(["--resume", "s-1"]);
    expect(ptys[0].options.cwd).toBe(driver.cwd);
  });

  it("keeps a take-over apart from the agent's shell", async () => {
    const { manager } = setup();
    const shell = await manager.open("fix-login-3f2a");
    const taken = await manager.takeOver("fix-login-3f2a");
    expect(taken.id).not.toBe(shell.id);
    expect((await manager.takeOver("fix-login-3f2a")).id).toBe(taken.id);
    expect((await manager.open("fix-login-3f2a")).id).toBe(shell.id);
  });

  it("hands back once when the CLI exits", async () => {
    const { manager, ptys, driver } = setup();
    const { id } = await manager.takeOver("fix-login-3f2a");

    ptys[0].end(0);
    ptys[0].end(0);
    await settled();

    expect(driver.calls).toEqual(["takeover fix-login-3f2a", "handback fix-login-3f2a"]);
    expect(manager.list().find((t) => t.id === id)).toMatchObject({ exited: true, problem: null });
  });

  it("ends the CLI on Hand back, and hands back once it has exited", async () => {
    const { manager, ptys, driver } = setup();
    const { id } = await manager.takeOver("fix-login-3f2a");

    manager.handBack(id);
    expect(ptys[0].killed).toBe(true);
    expect(driver.calls).toEqual(["takeover fix-login-3f2a"]);

    ptys[0].end(129);
    await settled();
    expect(driver.calls.at(-1)).toBe("handback fix-login-3f2a");
  });

  it("escalates Hand back to SIGKILL, and says so when even that did not end the CLI", async () => {
    const { manager, ptys, driver, elapse } = setup();
    const { id } = await manager.takeOver("fix-login-3f2a");

    manager.handBack(id);
    await elapse();
    expect(ptys[0].signals).toEqual(["SIGHUP", "SIGKILL"]);
    await elapse();

    expect(driver.calls).toEqual(["takeover fix-login-3f2a"]);
    expect(manager.list()[0].problem).toBe(
      "the CLI did not end; the agent stays taken over until it does",
    );

    // When it ends after all, the agent is handed back and the notice goes.
    ptys[0].end(137);
    await settled();
    expect(driver.calls.at(-1)).toBe("handback fix-login-3f2a");
    expect(manager.list()[0].problem).toBeNull();
  });

  it("hands back on closing its tab only once the CLI has exited", async () => {
    const { manager, ptys, driver } = setup();
    const { id } = await manager.takeOver("fix-login-3f2a");

    const closed = manager.close(id);
    await settled();
    expect(ptys[0].signals).toEqual(["SIGHUP"]);
    expect(manager.list()).toEqual([]);
    expect(driver.calls).toEqual(["takeover fix-login-3f2a"]);

    ptys[0].end(129);
    await closed;
    expect(driver.calls).toEqual(["takeover fix-login-3f2a", "handback fix-login-3f2a"]);
  });

  it("kills a CLI that outlives the grace, and hands back once that has ended it", async () => {
    const { manager, ptys, driver, timers, elapse } = setup();
    const { id } = await manager.takeOver("fix-login-3f2a");

    const closed = manager.close(id);
    await settled();
    expect(timers.map((timer) => timer.ms)).toEqual([CLOSE_GRACE_MS]);
    await elapse();
    expect(ptys[0].signals).toEqual(["SIGHUP", "SIGKILL"]);
    expect(driver.calls).toEqual(["takeover fix-login-3f2a"]);

    ptys[0].end(137);
    await closed;
    expect(driver.calls.at(-1)).toBe("handback fix-login-3f2a");
  });

  it("does not hand back a CLI that even SIGKILL did not end", async () => {
    const { manager, driver, elapse } = setup();
    const { id } = await manager.takeOver("fix-login-3f2a");

    const closed = manager.close(id);
    await elapse();
    await elapse();
    await closed;

    // Left paused: the state shows it, and `handback` clears it once the process is gone.
    expect(driver.calls).toEqual(["takeover fix-login-3f2a"]);
  });

  it("hands back every take-over before the app quits", async () => {
    const { manager, ptys, driver } = setup();
    await manager.takeOver("fix-login-3f2a");
    await manager.open("fix-login-3f2a");

    const quit = manager.closeAll();
    await settled();
    expect(ptys.map((pty) => pty.killed)).toEqual([true, true]);
    ptys[0].end(129);
    await quit;
    expect(driver.calls.at(-1)).toBe("handback fix-login-3f2a");
  });

  it("passes on agentd's refusal and starts nothing", async () => {
    const { manager, ptys, driver } = setup();
    driver.refusal = "cannot take over fix-login-3f2a: a turn is running; stop it first or wait";

    await expect(manager.takeOver("fix-login-3f2a")).rejects.toThrow("a turn is running");
    expect(ptys).toHaveLength(0);
    expect(manager.list()).toEqual([]);
  });

  it("hands back at once when the CLI cannot start", async () => {
    const { manager, driver } = setup();
    driver.cwd = "/nowhere";

    await expect(manager.takeOver("fix-login-3f2a")).rejects.toThrow("/nowhere is not a directory");
    expect(driver.calls).toEqual(["takeover fix-login-3f2a", "handback fix-login-3f2a"]);
  });

  it("says when the CLI could not start and the agent could not be handed back either", async () => {
    const { manager, driver } = setup();
    driver.cwd = "/nowhere";
    driver.handBackFails = true;

    await expect(manager.takeOver("fix-login-3f2a")).rejects.toThrow(
      "/nowhere is not a directory; the agent could not be handed back: agentd is not reachable",
    );
  });

  it("says so when handing back fails", async () => {
    const { manager, ptys, driver } = setup();
    driver.handBackFails = true;
    const { id } = await manager.takeOver("fix-login-3f2a");

    ptys[0].end(0);
    await settled();

    expect(manager.list().find((t) => t.id === id)?.problem).toBe(
      "could not hand back: agentd is not reachable",
    );
  });
});

describe("findAgent", () => {
  const state = {
    projects: [
      { name: "my-app", agents: [{ id: "fix-login-3f2a", name: "fix login", cwd: "/w/a" }] },
      { name: "other", agents: [{ id: "b-1", name: "b", cwd: null }] },
    ],
  };

  it("finds an agent's name and directory in any project", () => {
    expect(findAgent(state, "fix-login-3f2a")).toEqual({
      id: "fix-login-3f2a",
      name: "fix login",
      cwd: "/w/a",
    });
    expect(findAgent(state, "b-1")).toEqual({ id: "b-1", name: "b", cwd: null });
  });

  it("answers null for an unknown agent or no state yet", () => {
    expect(findAgent(state, "nobody")).toBeNull();
    expect(findAgent(null, "b-1")).toBeNull();
    expect(findAgent({ projects: "x" }, "b-1")).toBeNull();
  });
});

describe("OscWatcher", () => {
  it("reads OSC 9 and OSC 777 notifications ended by BEL or ST", () => {
    const watcher = new OscWatcher();
    expect(watcher.push("x\x1b]9;Tests passed\x07y")).toEqual(["Tests passed"]);
    expect(watcher.push("\x1b]777;notify;Claude;Needs your input\x1b\\")).toEqual([
      "Claude: Needs your input",
    ]);
    expect(watcher.push("\x1b]777;notify;Only a title\x07")).toEqual(["Only a title"]);
  });

  it("joins a sequence split across chunks", () => {
    const watcher = new OscWatcher();
    expect(watcher.push("out\x1b")).toEqual([]);
    expect(watcher.push("]9;Wai")).toEqual([]);
    expect(watcher.push("ting\x1b")).toEqual([]);
    expect(watcher.push("\\more")).toEqual(["Waiting"]);
  });

  it("ignores progress reports, titles and other sequences", () => {
    const watcher = new OscWatcher();
    expect(watcher.push("\x1b]9;4;1;50\x07\x1b]0;my title\x07\x1b]777;other;x\x07")).toEqual([]);
  });

  it("drops an unterminated sequence that grows too long", () => {
    const watcher = new OscWatcher();
    watcher.push("\x1b]9;" + "x".repeat(10_000));
    expect(watcher.push("\x07\x1b]9;next\x07")).toEqual(["next"]);
  });
});

describe("Run commands", () => {
  const LEAD = "fix-login-3f2a";
  const command = (name: string, port: string, line = "pnpm dev"): RunCommand => ({
    name,
    command: line,
    cwd: `${AGENTS[LEAD].cwd}/${name}`,
    env: { PORT: port, ORCH_RUN: name },
  });
  const both = () => [command("backend", "20009"), command("frontend", "20008")];

  it("runs each in a terminal of its own, with its folder and port, and none twice", async () => {
    const { manager, ptys, driver } = setup();
    driver.commands = both();
    await manager.run(LEAD);
    await manager.run(LEAD);

    expect(ptys.map((pty) => [pty.file, pty.args, pty.options.cwd, pty.options.env.PORT])).toEqual([
      ["/bin/zsh", ["-c", "pnpm dev"], `${AGENTS[LEAD].cwd}/backend`, "20009"],
      ["/bin/zsh", ["-c", "pnpm dev"], `${AGENTS[LEAD].cwd}/frontend`, "20008"],
    ]);
    const [backend] = manager.list();
    expect(backend).toMatchObject({ kind: "run", title: "backend", command: "pnpm dev", busy: true });
    expect(manager.attach(backend.id)).toBe("$ pnpm dev\r\n");
    // Open terminal opens a shell, not one of them.
    expect((await manager.open(LEAD)).kind).toBe("shell");
  });

  it("starts nothing while none are confirmed", async () => {
    const { manager, ptys } = setup();
    await expect(manager.run(LEAD)).rejects.toThrow("Confirm the project's run commands first.");
    expect(ptys).toEqual([]);
  });

  it("restarts one in its place once it has ended, as the project has it now", async () => {
    const { manager, ptys, driver, data } = setup();
    driver.commands = both();
    await manager.run(LEAD);
    const [backend, frontend] = manager.list();
    manager.resize(backend.id, 120, 40);

    driver.commands = [command("backend", "20009", "pnpm dev:mock"), driver.commands[1]];
    const restarted = manager.restart(backend.id);
    await settled();
    expect(ptys[0].signals).toEqual(["SIGHUP"]);
    expect(ptys).toHaveLength(2); // its port is still taken
    ptys[0].end(129);
    await restarted;

    expect(ptys[2].args).toEqual(["-c", "pnpm dev:mock"]);
    expect(ptys[2].options).toMatchObject({ cols: 120, rows: 40 });
    expect(manager.list().map(({ id, exited }) => [id, exited])).toEqual([
      [backend.id, false],
      [frontend.id, false],
    ]);
    // Its view, which stays, is cleared first; what the old one still says is not shown.
    expect(data.at(-1)).toEqual([backend.id, "\x1bc$ pnpm dev:mock\r\n"]);
    ptys[0].emit("late");
    expect(manager.attach(backend.id)).not.toContain("late");
  });

  it("restarts it once for two clicks, and kills one that does not end", async () => {
    const { manager, ptys, driver, elapse } = setup();
    driver.commands = [command("backend", "20009")];
    await manager.run(LEAD);
    const { id } = manager.list()[0];
    const clicks = [manager.restart(id), manager.restart(id)];
    await settled();
    await elapse();
    expect(ptys[0].signals).toContain("SIGKILL");
    ptys[0].end(137);
    await Promise.all(clicks);
    expect(ptys).toHaveLength(2);
  });

  it("waits for the server its script left behind, and kills it in the end", async () => {
    const { manager, ptys, driver, group, elapse } = setup();
    driver.commands = [command("backend", "20009")];
    await manager.run(LEAD);
    group.alive = true;
    const restarted = manager.restart(manager.list()[0].id);
    await settled();
    ptys[0].end(129);
    await settled();
    expect(ptys).toHaveLength(1);
    for (let polls = 0; polls <= CLOSE_GRACE_MS / GROUP_POLL_MS; polls++) await elapse();
    expect(group.signals).toEqual(["SIGHUP", "SIGKILL"]);
    group.alive = false;
    await elapse();
    await restarted;
    expect(ptys).toHaveLength(2);
  });

  it("runs them again only once those that were stopped have ended", async () => {
    const { manager, ptys, driver } = setup();
    driver.commands = [command("backend", "20009")];
    await manager.run(LEAD);
    void manager.close(manager.list()[0].id);
    const again = manager.run(LEAD);
    await settled();
    expect(ptys).toHaveLength(1);
    ptys[0].end(129);
    await again;
    expect(ptys).toHaveLength(2);
  });

  it("leaves one running that is no longer the project's", async () => {
    const { manager, ptys, driver } = setup();
    driver.commands = [command("backend", "20009")];
    await manager.run(LEAD);
    driver.commands = null;
    await expect(manager.restart(manager.list()[0].id)).rejects.toThrow("Confirm");
    expect(ptys[0].killed).toBe(false);
  });

  it("starts one that ended again in the same terminal", async () => {
    const { manager, ptys, driver } = setup();
    driver.commands = both();
    await manager.run(LEAD);
    const before = manager.list().map(({ id }) => id);
    ptys[0].end(1);
    expect(manager.list()[0]).toMatchObject({ exited: true, exitCode: 1, busy: false });
    await manager.run(LEAD);
    expect(ptys).toHaveLength(3);
    expect(manager.list().map(({ id }) => id)).toEqual(before);
    expect(manager.list()[0].exited).toBe(false);
  });

  it("ends them with their chat, and leaves its shells", async () => {
    const { manager, ptys, driver } = setup();
    driver.commands = [command("backend", "20009")];
    await manager.run(LEAD);
    await manager.open(LEAD);
    manager.closeCommands(() => false);
    expect(manager.list()).toHaveLength(2);
    manager.closeCommands((id) => id === LEAD);
    expect(manager.list().map(({ kind }) => kind)).toEqual(["shell"]);
    expect(ptys.map((pty) => pty.killed)).toEqual([true, false]);
  });

  it("tells an agent that is gone from a state that does not say", () => {
    const projects = [{ agents: [{ id: LEAD, name: "fix login", cwd: "/work" }] }];
    expect(agentGone(null, LEAD)).toBe(false);
    expect(agentGone({ projects, archived: [] }, LEAD)).toBe(false);
    expect(agentGone({ projects, archived: [LEAD] }, LEAD)).toBe(true);
    expect(agentGone({ projects: [{ agents: [] }] }, LEAD)).toBe(true);
    expect(agentGone({ projects: [], archived: [] }, LEAD)).toBe(false);
  });

  it("opens a shell in a repository of the folder, and nowhere else", async () => {
    const { manager, ptys } = setup();
    const opened = await manager.open(LEAD, true, "backend");
    expect(opened).toMatchObject({ kind: "shell", repo: "backend" });
    expect(ptys[0].options.cwd).toBe(`${AGENTS[LEAD].cwd}/backend`);
    for (const repo of ["../other", "..", "a/b"]) {
      await expect(manager.open(LEAD, true, repo)).rejects.toThrow("no repository");
    }
  });
});
