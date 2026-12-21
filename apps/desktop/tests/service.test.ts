import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  backoff,
  classify,
  type Child,
  type ServiceState,
  type ServiceStatus,
  ServiceSupervisor,
  type SpawnSpec,
} from "../src/main/service";
import { homeDigest, orchHome } from "../src/main/system";

const DIGEST = "0123456789abcdef";
const OURS = { tool: "orchestrator", version: "1.2.3", home: DIGEST };

class FakeChild implements Child {
  exited = false;
  signals: string[] = [];
  private waiting: (() => void)[] = [];
  constructor(
    readonly pid: number,
    private readonly world: FakeWorld,
  ) {}
  kill(signal: "SIGTERM" | "SIGKILL") {
    this.signals.push(signal);
    if (signal === "SIGKILL" || !this.world.ignoreTerm) this.exit();
  }
  onExit(callback: () => void) {
    if (this.exited) callback();
    else this.waiting.push(callback);
  }
  /** The process dies, and the service with it. */
  exit() {
    if (this.exited) return;
    this.exited = true;
    if (this.world.child === this) this.world.reply = undefined;
    for (const callback of this.waiting.splice(0)) callback();
  }
}

/** One port: what answers on it (`undefined` = nothing), and the children spawned. */
class FakeWorld {
  reply: unknown = undefined;
  spawned: SpawnSpec[] = [];
  children: FakeChild[] = [];
  sleeps: number[] = [];
  /** What a spawned service does: come up after some pings, or die at once. */
  onSpawn: "up" | "die" | "hang" = "up";
  ignoreTerm = false;

  get child(): FakeChild | undefined {
    return this.children.at(-1);
  }

  deps = {
    getJson: async (url: string) => {
      expect(url).toBe("http://127.0.0.1:9123/api/ping");
      if (this.reply === undefined) throw new Error("ECONNREFUSED");
      return this.reply;
    },
    spawn: (spec: SpawnSpec) => {
      this.spawned.push(spec);
      const child = new FakeChild(100 + this.children.length, this);
      this.children.push(child);
      if (this.onSpawn === "up") this.reply = OURS;
      if (this.onSpawn === "die") queueMicrotask(() => child.exit());
      return child;
    },
    sleep: (ms: number) => {
      this.sleeps.push(ms);
      return new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
}

let supervisor: ServiceSupervisor | undefined;

afterEach(async () => {
  await supervisor?.stop();
  supervisor = undefined;
});

function supervise(
  world: FakeWorld,
  extra: { maxFailures?: number; python?: string[]; prepare?: () => Promise<void> } = {},
) {
  supervisor = new ServiceSupervisor(world.deps, {
    port: 9123,
    home: "/tmp/home-a",
    homeDigest: DIGEST,
    serviceDir: "/src/services/agentd",
    env: { PATH: "/usr/bin" },
    startTimeoutMs: 2000,
    stopGraceMs: 1000,
    ...extra,
  });
  const states: ServiceState[] = [];
  supervisor.onStatus((status) => {
    if (states.at(-1) !== status.state) states.push(status.state);
  });
  supervisor.start();
  return { supervisor, states };
}

async function until(condition: () => boolean) {
  for (let i = 0; i < 5000; i++) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("condition never became true");
}

describe("ServiceSupervisor", () => {
  it("uses a running service of the same home without starting one", async () => {
    const world = new FakeWorld();
    world.reply = OURS;
    const { supervisor } = supervise(world);
    await until(() => supervisor.current.state === "running");
    expect(supervisor.current).toMatchObject({ version: "1.2.3", owned: false, pid: null });
    await until(() => world.sleeps.length > 3);
    expect(world.spawned).toEqual([]);
  });

  it("starts the service when nothing answers, with the home and the port", async () => {
    const world = new FakeWorld();
    const { supervisor, states } = supervise(world);
    await until(() => supervisor.current.state === "running");
    expect(world.spawned).toEqual([
      {
        command: "uv",
        args: ["run", "python", "-m", "agentd", "web", "--host", "127.0.0.1", "--port", "9123"],
        cwd: "/src/services/agentd",
        env: { PATH: "/usr/bin", ORCH_HOME: "/tmp/home-a" },
      },
    ]);
    expect(supervisor.current).toMatchObject({ owned: true, pid: 100, version: "1.2.3" });
    expect(states.slice(0, 2)).toEqual(["starting", "running"]);
  });

  it("sets the packaged app's service up first, then starts it with that Python", async () => {
    const world = new FakeWorld();
    let prepared = 0;
    const { supervisor, states } = supervise(world, {
      python: ["/support/venv/bin/python"],
      prepare: async () => {
        prepared += 1;
        expect(world.spawned).toEqual([]);
      },
    });
    await until(() => supervisor.current.state === "running");
    expect(prepared).toBe(1);
    expect(states.slice(0, 3)).toEqual(["setup", "starting", "running"]);
    expect(world.spawned[0]).toMatchObject({
      command: "/support/venv/bin/python",
      args: ["-m", "agentd", "web", "--host", "127.0.0.1", "--port", "9123"],
    });
    world.child!.exit(); // a restart doesn't set it up again
    await until(() => world.children.length === 2 && supervisor.current.state === "running");
    expect(prepared).toBe(1);
  });

  it("keeps the defaults for options given as undefined, as a development run gives them", async () => {
    const world = new FakeWorld();
    const { supervisor } = supervise(world, { python: undefined, prepare: undefined });
    await until(() => supervisor.current.state === "running");
    expect(world.spawned[0]).toMatchObject({
      command: "uv",
      args: ["run", "python", "-m", "agentd", "web", "--host", "127.0.0.1", "--port", "9123"],
    });
  });

  it("doesn't set up when a service of the same home already runs", async () => {
    const world = new FakeWorld();
    world.reply = OURS;
    let prepared = 0;
    const { supervisor } = supervise(world, {
      prepare: async () => {
        prepared += 1;
      },
    });
    await until(() => supervisor.current.state === "running");
    expect(prepared).toBe(0);
  });

  it("shows a failed setup as the error and starts nothing", async () => {
    const world = new FakeWorld();
    const { supervisor, states } = supervise(world, {
      prepare: async () => {
        throw new Error("setting up the service failed: error: Failed to download Python");
      },
    });
    await until(() => supervisor.current.state === "error");
    expect(states).toEqual(["setup", "error"]);
    expect(supervisor.current.error).toBe(
      "setting up the service failed: error: Failed to download Python",
    );
    expect(world.spawned).toEqual([]);
  });

  it("refuses a port served for another home", async () => {
    const world = new FakeWorld();
    world.reply = { ...OURS, home: "ffffffffffffffff" };
    const { supervisor } = supervise(world);
    await until(() => supervisor.current.state === "error");
    expect(supervisor.current.error).toBe("port 9123 is served for another ORCH_HOME");
    await until(() => world.sleeps.length > 3);
    expect(world.spawned).toEqual([]);
  });

  it("refuses a port held by another program", async () => {
    const world = new FakeWorld();
    world.reply = null;
    const { supervisor } = supervise(world);
    await until(() => supervisor.current.state === "error");
    expect(supervisor.current.error).toBe("port 9123 is held by another program");
    expect(world.spawned).toEqual([]);
  });

  it("restarts the service when it dies", async () => {
    const world = new FakeWorld();
    const { supervisor, states } = supervise(world);
    await until(() => supervisor.current.state === "running");
    const restarting: ServiceStatus[] = [];
    supervisor.onStatus((status) => {
      if (status.state === "restarting") restarting.push(status);
    });
    world.child!.exit();
    await until(() => world.children.length === 2 && supervisor.current.state === "running");
    expect(states).toEqual(["starting", "running", "restarting", "running"]);
    expect(supervisor.current.pid).toBe(101);
    // The dead process is not shown while the next one starts.
    expect(restarting[0]).toMatchObject({ owned: false, pid: null });
  });

  it("restarts a service it started that stops answering", async () => {
    const world = new FakeWorld();
    const { supervisor } = supervise(world);
    await until(() => supervisor.current.state === "running");
    const hung = world.child!;
    world.reply = undefined;
    await until(() => world.children.length === 2 && supervisor.current.state === "running");
    expect(hung.signals).toEqual(["SIGTERM"]);
  });

  it("backs off between failed starts and gives up after the limit", async () => {
    const world = new FakeWorld();
    world.onSpawn = "die";
    const { supervisor } = supervise(world, { maxFailures: 3 });
    await until(() => supervisor.current.state === "error");
    expect(world.spawned).toHaveLength(3);
    expect(world.sleeps.filter((ms) => ms >= 1000)).toEqual([1000, 2000]);
    expect(supervisor.current.error).toBe("the service failed to start 3 times in a row; gave up");
  });

  it("kills a service that never comes up within the start timeout", async () => {
    const world = new FakeWorld();
    world.onSpawn = "hang";
    const { supervisor } = supervise(world, { maxFailures: 1 });
    await until(() => supervisor.current.state === "error");
    expect(world.children[0].signals).toEqual(["SIGTERM"]);
  });

  it("stops a service it started, with SIGKILL when SIGTERM is not enough", async () => {
    const world = new FakeWorld();
    world.ignoreTerm = true;
    const { supervisor } = supervise(world);
    await until(() => supervisor.current.state === "running");
    await supervisor.stop();
    expect(world.child!.signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(world.child!.exited).toBe(true);
  });

  it("leaves a service it found running alone on stop", async () => {
    const world = new FakeWorld();
    world.reply = OURS;
    const { supervisor } = supervise(world);
    await until(() => supervisor.current.state === "running");
    await supervisor.stop();
    expect(world.reply).toEqual(OURS);
  });
});

describe("classify", () => {
  it("tells our service from others", () => {
    expect(classify(OURS, DIGEST)).toEqual({ kind: "ours", version: "1.2.3" });
    expect(classify({ ...OURS, home: "x" }, DIGEST)).toEqual({ kind: "other-home" });
    expect(classify({ tool: "something" }, DIGEST)).toEqual({ kind: "foreign" });
    expect(classify(null, DIGEST)).toEqual({ kind: "foreign" });
    expect(classify("text", DIGEST)).toEqual({ kind: "foreign" });
  });
});

describe("backoff", () => {
  it("waits nothing first, then doubles up to 30 seconds", () => {
    expect([0, 1, 2, 3, 6, 10].map(backoff)).toEqual([0, 1000, 2000, 4000, 30_000, 30_000]);
  });
});

describe("the home", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("is ORCH_HOME, else ~/.orchestrator", () => {
    expect(orchHome({ ORCH_HOME: "/data/home" })).toBe("/data/home");
    expect(orchHome({})).toMatch(/[/\\]\.orchestrator$/);
  });

  it("is digested by its resolved path, as /api/ping reports it", () => {
    dir = mkdtempSync(join(tmpdir(), "desktop-home-"));
    const real = join(dir, "real");
    const link = join(dir, "link");
    expect(homeDigest(real)).toMatch(/^[0-9a-f]{16}$/);
    symlinkSync(real, link);
    expect(homeDigest(link)).toBe(homeDigest(real));
  });
});
