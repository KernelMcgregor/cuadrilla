// Supervision of the Python service (services/agentd): find it, start it when it isn't running,
// check its health and restart it when it dies (ADR 0002). Spawning, pinging and sleeping are
// injected, so the tests run without Electron or Python.

export type ServiceState =
  | "checking"
  | "setup"
  | "starting"
  | "running"
  | "restarting"
  | "error";

export interface ServiceStatus {
  state: ServiceState;
  port: number;
  version: string | null;
  /** True when this app started the service, so it stops it on quit. */
  owned: boolean;
  /** Process id of the service this app started (the process group on Unix). */
  pid: number | null;
  error: string | null;
}

/** What answers on the port: our service, one of another home, another program, or nothing. */
export type Probe =
  | { kind: "ours"; version: string }
  | { kind: "other-home" }
  | { kind: "foreign" }
  | { kind: "none" };

export interface Child {
  pid: number | null;
  kill(signal: "SIGTERM" | "SIGKILL"): void;
  /** Calls back once the process has exited, at once if it already has. */
  onExit(callback: () => void): void;
}

export interface SpawnSpec {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
}

export interface Deps {
  /** GET the URL: the parsed JSON body, `null` for a reply that isn't JSON or isn't 2xx, or a
   *  thrown error when nothing answers (or it doesn't answer in time). */
  getJson(url: string): Promise<unknown>;
  spawn(spec: SpawnSpec): Child;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export interface Options {
  port: number;
  /** ORCH_HOME, passed to the service as is. */
  home: string;
  /** The digest `/api/ping` reports for `home` (see `homeDigest`). */
  homeDigest: string;
  /** Directory the service runs in: the checkout's services/agentd, or the packaged app's
   *  support folder. */
  serviceDir: string;
  /** The Python that runs `-m agentd`: the checkout's through `uv run` (the default), or the
   *  packaged app's environment (bundle.ts). */
  python?: string[];
  /** Run once before the first service this app starts, as the state `setup`: the packaged
   *  app makes the service's environment here (bundle.ts). A failure is the error state. */
  prepare?: (() => Promise<void>) | null;
  env?: Record<string, string | undefined>;
  pollMs?: number;
  startTimeoutMs?: number;
  maxFailures?: number;
  stopGraceMs?: number;
}

/** Delay before the next start after `failures` failed starts in a row: none, then 1s, 2s, 4s…
 *  up to 30s. */
export function backoff(failures: number): number {
  return failures === 0 ? 0 : Math.min(1000 * 2 ** (failures - 1), 30_000);
}

export function classify(body: unknown, homeDigest: string): Probe {
  if (typeof body !== "object" || body === null) return { kind: "foreign" };
  const reply = body as Record<string, unknown>;
  if (reply.tool !== "orchestrator") return { kind: "foreign" };
  if (reply.home !== homeDigest) return { kind: "other-home" };
  return { kind: "ours", version: typeof reply.version === "string" ? reply.version : "" };
}

export class ServiceSupervisor {
  private readonly opts: Required<Options>;
  private status: ServiceStatus;
  private readonly listeners = new Set<(status: ServiceStatus) => void>();
  private child: Child | null = null;
  private childAlive = false;
  private stopped = false;
  private wake = new AbortController();
  private loop: Promise<void> | null = null;
  private prepared = false;

  constructor(
    private readonly deps: Deps,
    options: Options,
  ) {
    this.opts = {
      python: ["uv", "run", "python"],
      prepare: null,
      env: {},
      pollMs: 2000,
      startTimeoutMs: 30_000,
      maxFailures: 5,
      stopGraceMs: 5000,
      // An option given as undefined keeps its default.
      ...Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)),
    } as Required<Options>;
    this.status = {
      state: "checking",
      port: options.port,
      version: null,
      owned: false,
      pid: null,
      error: null,
    };
  }

  get current(): ServiceStatus {
    return this.status;
  }

  get url(): string {
    return `http://127.0.0.1:${this.opts.port}`;
  }

  onStatus(listener: (status: ServiceStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(): void {
    this.loop ??= this.run();
  }

  /** Stop supervising, and stop the service if this app started it. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.wake.abort();
    await this.loop;
    await this.killChild();
  }

  private async run(): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      const probe = await this.probe();
      if (this.stopped) return;
      if (probe.kind === "ours") {
        failures = 0;
        this.set({
          state: "running",
          version: probe.version,
          owned: this.childAlive,
          pid: this.childAlive ? this.child!.pid : null,
          error: null,
        });
        await this.pause(this.opts.pollMs);
        continue;
      }
      if (probe.kind !== "none") {
        // Never start a second service over a port someone else holds; look again later.
        this.set({
          state: "error",
          version: null,
          error:
            probe.kind === "other-home"
              ? `port ${this.opts.port} is served for another ORCH_HOME`
              : `port ${this.opts.port} is held by another program`,
        });
        await this.pause(this.opts.pollMs);
        continue;
      }
      // Nothing answers: start the service, or restart it if it was there before.
      if (!this.prepared && this.opts.prepare) {
        this.set({ state: "setup", version: null, error: null });
        try {
          await this.opts.prepare();
        } catch (error) {
          // Nothing to start: the next launch of the app tries again.
          this.set({ state: "error", error: error instanceof Error ? error.message : String(error) });
          return;
        }
        if (this.stopped) return;
      }
      this.prepared = true;
      if (failures >= this.opts.maxFailures) {
        await this.killChild();
        this.set({
          state: "error",
          owned: false,
          pid: null,
          error: `the service failed to start ${failures} times in a row; gave up`,
        });
        return;
      }
      const restarting = this.status.state === "running" || this.status.state === "restarting";
      this.set({
        state: restarting ? "restarting" : "starting",
        version: null,
        owned: this.childAlive,
        pid: this.childAlive ? this.child!.pid : null,
      });
      await this.pause(backoff(failures));
      if (this.stopped) return;
      if (await this.startChild()) failures = 0;
      else failures += 1;
    }
  }

  private async probe(): Promise<Probe> {
    let body: unknown;
    try {
      body = await this.deps.getJson(`${this.url}/api/ping`);
    } catch {
      return { kind: "none" };
    }
    return classify(body, this.opts.homeDigest);
  }

  /** Spawn the service and wait until it answers as ours. False if it exits or times out. */
  private async startChild(): Promise<boolean> {
    await this.killChild();
    const [command, ...python] = this.opts.python;
    const child = this.deps.spawn({
      command,
      args: [...python, "-m", "agentd", "web", "--host", "127.0.0.1"]
        .concat(["--port", String(this.opts.port)]),
      cwd: this.opts.serviceDir,
      env: { ...this.opts.env, ORCH_HOME: this.opts.home },
    });
    this.child = child;
    this.childAlive = true;
    child.onExit(() => {
      if (this.child !== child) return;
      this.childAlive = false;
      this.wake.abort();
    });
    this.set({ owned: true, pid: child.pid, error: null });
    const step = Math.min(250, this.opts.pollMs);
    for (let waited = 0; waited < this.opts.startTimeoutMs; waited += step) {
      if (this.stopped || !this.childAlive) break;
      const probe = await this.probe();
      if (probe.kind === "ours") return true;
      if (probe.kind !== "none") break;
      await this.pause(step);
    }
    if (!this.stopped) await this.killChild();
    return false;
  }

  /** Sleep, cut short when the service started here exits or the supervisor stops. */
  private async pause(ms: number): Promise<void> {
    if (ms <= 0) return;
    if (this.wake.signal.aborted && !this.stopped) this.wake = new AbortController();
    if (this.stopped) return;
    await this.deps.sleep(ms, this.wake.signal);
  }

  private async killChild(): Promise<void> {
    const child = this.child;
    if (!child || !this.childAlive) {
      this.child = null;
      return;
    }
    const exited = new Promise<void>((resolve) => child.onExit(resolve));
    child.kill("SIGTERM");
    const grace = new AbortController();
    const timedOut = this.deps.sleep(this.opts.stopGraceMs, grace.signal).then(() => "timeout");
    if ((await Promise.race([exited.then(() => "exited"), timedOut])) === "timeout") {
      child.kill("SIGKILL");
      await exited;
    }
    grace.abort();
    this.childAlive = false;
    this.child = null;
  }

  private set(change: Partial<ServiceStatus>): void {
    const next = { ...this.status, ...change };
    const same = (Object.keys(next) as (keyof ServiceStatus)[]).every(
      (key) => next[key] === this.status[key],
    );
    if (same) return;
    this.status = next;
    for (const listener of this.listeners) listener(next);
  }
}
