// The terminals: one shell per agent, opened in its worktree, and one take-over per agent (its
// conversation driven interactively while agentd holds its turns, ADR 0005). They live here in
// the main process (ADR 0002), so a reload of the UI or a hidden tab loses nothing: each keeps
// its latest output for a renderer that comes back. OSC 9 and OSC 777 notifications ask for the
// user's attention.

/** What the manager uses of a node-pty terminal. */
export interface Pty {
  readonly pid: number;
  onData(listener: (chunk: string) => void): void;
  onExit(listener: (event: { exitCode: number }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  /** SIGHUP unless named. */
  kill(signal?: string): void;
}

export interface SpawnOptions {
  name: string;
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
}

export interface TerminalDeps {
  spawn(file: string, args: string[], options: SpawnOptions): Pty;
  isDirectory(path: string): boolean;
  wait(ms: number): Promise<void>;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}

/** The agent as the manager needs it, from the live state. */
export interface AgentInfo {
  id: string;
  name: string;
  cwd: string | null;
}

/** agentd's take-over of an agent (`POST /api/agents/{id}/takeover` and `/handback`). */
export interface TakeoverDriver {
  /** Pause the agent's turns; what to run, and where, to drive its conversation. Throws
   *  agentd's refusal (a turn is running, no session yet, already taken over). */
  takeOver(agentId: string): Promise<{ argv: string[]; cwd: string }>;
  handBack(agentId: string): Promise<void>;
  /** What its chat's terminals get beside the app's environment: the chat's ports. */
  environment(agentId: string): Promise<Record<string, string>>;
}

/** A terminal as the renderer lists it. */
export interface TerminalInfo {
  id: string;
  agentId: string;
  /** A shell in the agent's worktree, or its conversation taken over. */
  kind: "shell" | "takeover";
  title: string;
  exited: boolean;
  exitCode: number | null;
  /** The last notification the terminal asked for attention with, until it is seen. */
  attention: string | null;
  /** What went wrong after it started (a take-over that could not be handed back). */
  problem: string | null;
}

/** An agent of the live state (the body of agentd's `/api/state`), or null. */
export function findAgent(state: unknown, id: string): AgentInfo | null {
  const projects = (state as { projects?: unknown } | null)?.projects;
  if (!Array.isArray(projects)) return null;
  for (const project of projects) {
    const agents = (project as { agents?: unknown } | null)?.agents;
    if (!Array.isArray(agents)) continue;
    const found = agents.find((agent) => (agent as { id?: unknown } | null)?.id === id);
    if (found) {
      const { name, cwd } = found as { name?: unknown; cwd?: unknown };
      return {
        id,
        name: typeof name === "string" ? name : id,
        cwd: typeof cwd === "string" ? cwd : null,
      };
    }
  }
  return null;
}

export interface TerminalEvents {
  data(id: string, chunk: string): void;
  changed(list: TerminalInfo[]): void;
}

/** How long a closed take-over's CLI has to end after SIGHUP, then after SIGKILL. The agent is
 *  handed back only once it has ended: agentd would otherwise start a turn on the session the
 *  CLI still writes (ADR 0005). */
export const CLOSE_GRACE_MS = 5000;
export const KILL_GRACE_MS = 2000;
/** How long Open terminal waits for a new agent's worktree, and how often it looks. */
export const WORKTREE_WAIT_MS = 10_000;
export const WORKTREE_POLL_MS = 250;

/** How much output each terminal keeps for a renderer that comes back, in characters. */
export const SCROLLBACK_LIMIT = 256 * 1024;
const OSC_LIMIT = 4096;

const ESC = "\x1b";
const OSC = `${ESC}]`;
const BEL = "\x07";
const ST = `${ESC}\\`;

/** Finds OSC 9 and OSC 777 `notify` sequences in a stream of output, also when a chunk ends
 *  inside one. OSC 9;4 (progress, as ConEmu and Windows Terminal read it) is not a notice. */
export class OscWatcher {
  private pending = "";

  push(chunk: string): string[] {
    let text = this.pending + chunk;
    this.pending = "";
    const notices: string[] = [];
    for (;;) {
      const start = text.indexOf(OSC);
      if (start < 0) {
        // A lone ESC at the end may start the next sequence.
        if (text.endsWith(ESC)) this.pending = ESC;
        return notices;
      }
      const body = text.slice(start + OSC.length);
      const bel = body.indexOf(BEL);
      const st = body.indexOf(ST);
      const ends = [bel, st].filter((at) => at >= 0);
      if (ends.length === 0) {
        if (body.length < OSC_LIMIT) this.pending = text.slice(start);
        return notices;
      }
      const end = Math.min(...ends);
      const notice = parseNotice(body.slice(0, end));
      if (notice !== null) notices.push(notice);
      text = body.slice(end + (end === st ? ST.length : BEL.length));
    }
  }
}

function parseNotice(body: string): string | null {
  if (body.startsWith("9;")) {
    const message = body.slice(2);
    return message === "4" || message.startsWith("4;") ? null : message;
  }
  if (body.startsWith("777;notify;")) {
    const [title, ...rest] = body.slice("777;notify;".length).split(";");
    const text = rest.join(";");
    return text ? `${title}: ${text}` : title;
  }
  return null;
}

interface Terminal {
  info: TerminalInfo;
  pty: Pty;
  scrollback: string;
  watcher: OscWatcher;
  /** A take-over's hand-back, once started (it happens once, after the CLI has exited). */
  released: Promise<void> | null;
  /** Its process has exited (also after the tab was closed); `exit` resolves then. */
  ended: boolean;
  exit: Promise<void>;
}

export class TerminalManager {
  private terminals = new Map<string, Terminal>();
  private next = 1;

  constructor(
    private deps: TerminalDeps,
    private findAgent: (id: string) => AgentInfo | null,
    private driver: TakeoverDriver,
    private events: TerminalEvents,
  ) {}

  /** The agent's live shell, or a new one in its worktree. A new agent's worktree may not be
   *  made yet (the live state names it first): it waits up to WORKTREE_WAIT_MS for it. */
  async open(agentId: string): Promise<TerminalInfo> {
    const live = this.live(agentId, "shell");
    if (live) return { ...live.info };
    let agent = this.findAgent(agentId);
    if (agent === null) throw new Error(`no agent ${agentId}`);
    for (let waited = 0; !this.isDirectory(agent.cwd) && waited < WORKTREE_WAIT_MS; ) {
      await this.deps.wait(WORKTREE_POLL_MS);
      waited += WORKTREE_POLL_MS;
      agent = this.findAgent(agentId);
      if (agent === null) throw new Error(`no agent ${agentId}`);
    }
    const chat = await this.chatEnvironment(agentId);
    // Another open may have started its shell meanwhile.
    const started = this.live(agentId, "shell");
    if (started) return { ...started.info };
    if (!this.isDirectory(agent.cwd)) {
      const where = agent.cwd ?? "its directory";
      throw new Error(`${where} is not a directory yet: its worktree may still be being created`);
    }
    return this.start(agent, "shell", this.shell(), [], agent.cwd!, chat);
  }

  /** The agent's live take-over, or a new one: agentd pauses its turns and gives the command
   *  that continues its conversation, run here in its worktree until the user hands back. */
  async takeOver(agentId: string): Promise<TerminalInfo> {
    const live = this.live(agentId, "takeover");
    if (live) return { ...live.info };
    const agent = this.findAgent(agentId);
    if (agent === null) throw new Error(`no agent ${agentId}`);
    const chat = await this.chatEnvironment(agentId);
    const { argv, cwd } = await this.driver.takeOver(agentId);
    try {
      if (argv.length === 0) throw new Error("agentd gave no command to run");
      this.checkDirectory(cwd);
      return this.start(agent, "takeover", argv[0], argv.slice(1), cwd, chat);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        await this.driver.handBack(agentId);
      } catch (failure) {
        const why = failure instanceof Error ? failure.message : String(failure);
        throw new Error(`${message}; the agent could not be handed back: ${why}`);
      }
      throw error;
    }
  }

  /** End a take-over: its CLI is ended (SIGHUP, then SIGKILL), and the agent handed back once
   *  it has exited. Resolves then; a CLI that survives both is shown on its tab. */
  handBack(id: string): Promise<void> {
    const terminal = this.terminals.get(id);
    if (terminal?.info.kind !== "takeover" || terminal.ended) return Promise.resolve();
    terminal.pty.kill();
    return this.endTakeover(terminal);
  }

  list(): TerminalInfo[] {
    return [...this.terminals.values()].map((terminal) => ({ ...terminal.info }));
  }

  /** The terminal's latest output, for a renderer that shows it (again). */
  attach(id: string): string {
    return this.terminals.get(id)?.scrollback ?? "";
  }

  write(id: string, data: string): void {
    const terminal = this.terminals.get(id);
    if (terminal && !terminal.info.exited) terminal.pty.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const terminal = this.terminals.get(id);
    if (terminal && !terminal.info.exited && cols > 0 && rows > 0) terminal.pty.resize(cols, rows);
  }

  seen(id: string): void {
    const terminal = this.terminals.get(id);
    if (terminal?.info.attention) {
      terminal.info.attention = null;
      this.changed();
    }
  }

  /** Close a terminal: its process is ended. A take-over resolves once its CLI has exited and
   *  the agent is handed back; a CLI that not even SIGKILL ends leaves the agent paused. */
  close(id: string): Promise<void> {
    const terminal = this.terminals.get(id);
    if (!terminal) return Promise.resolve();
    this.terminals.delete(id);
    if (!terminal.ended) terminal.pty.kill();
    this.changed();
    return terminal.info.kind === "takeover" ? this.endTakeover(terminal) : Promise.resolve();
  }

  /** Close every terminal, for the app's quit: resolves once the take-overs are handed back. */
  async closeAll(): Promise<void> {
    await Promise.all([...this.terminals.keys()].map((id) => this.close(id)));
  }

  /** The chat's ports for its terminal; none when agentd cannot say: a terminal without them is
   *  better than no terminal. */
  private async chatEnvironment(agentId: string): Promise<Record<string, string>> {
    try {
      return await this.driver.environment(agentId);
    } catch {
      return {};
    }
  }

  private live(agentId: string, kind: TerminalInfo["kind"]): Terminal | undefined {
    return [...this.terminals.values()].find(
      (terminal) =>
        terminal.info.agentId === agentId && terminal.info.kind === kind && !terminal.info.exited,
    );
  }

  private isDirectory(cwd: string | null): boolean {
    return cwd !== null && cwd !== "" && this.deps.isDirectory(cwd);
  }

  private checkDirectory(cwd: string | null): void {
    if (!this.isDirectory(cwd)) {
      throw new Error(`${cwd ?? "its directory"} is not a directory`);
    }
  }

  private start(
    agent: AgentInfo,
    kind: TerminalInfo["kind"],
    file: string,
    args: string[],
    cwd: string,
    chat: Record<string, string>,
  ): TerminalInfo {
    const pty = this.deps.spawn(file, args, {
      name: "xterm-256color",
      cwd,
      env: { ...this.env(cwd), ...chat },
      cols: 80,
      rows: 24,
    });
    // An exited one of the agent and kind gives way to the new one.
    for (const terminal of this.terminals.values()) {
      if (terminal.info.agentId === agent.id && terminal.info.kind === kind) {
        this.terminals.delete(terminal.info.id);
      }
    }
    const info: TerminalInfo = {
      id: `t-${this.next++}`,
      agentId: agent.id,
      kind,
      title: kind === "takeover" ? `${agent.name} (take-over)` : agent.name,
      exited: false,
      exitCode: null,
      attention: null,
      problem: null,
    };
    let exited = () => {};
    const terminal: Terminal = {
      info,
      pty,
      scrollback: "",
      watcher: new OscWatcher(),
      released: null,
      ended: false,
      exit: new Promise<void>((resolve) => (exited = resolve)),
    };
    this.terminals.set(info.id, terminal);
    pty.onData((chunk) => this.output(terminal, chunk));
    pty.onExit(({ exitCode }) => {
      terminal.ended = true;
      exited();
      void this.release(terminal);
      if (this.terminals.get(info.id) !== terminal || info.exited) return;
      info.exited = true;
      info.exitCode = exitCode;
      this.changed();
    });
    this.changed();
    return { ...info };
  }

  private async endTakeover(terminal: Terminal): Promise<void> {
    const ended = (ms: number) =>
      Promise.race([terminal.exit.then(() => true), this.deps.wait(ms).then(() => false)]);
    if (!terminal.ended && !(await ended(CLOSE_GRACE_MS))) {
      terminal.pty.kill("SIGKILL");
      await ended(KILL_GRACE_MS);
    }
    if (terminal.ended) {
      await this.release(terminal);
    } else if (this.terminals.get(terminal.info.id) === terminal) {
      terminal.info.problem = "the CLI did not end; the agent stays taken over until it does";
      this.changed();
    }
  }

  /** Hand a take-over back to agentd, once; a failure is shown on its tab. */
  private release(terminal: Terminal): Promise<void> {
    if (terminal.info.kind !== "takeover") return Promise.resolve();
    terminal.released ??= this.driver.handBack(terminal.info.agentId).then(
      () => {
        if (terminal.info.problem === null) return;
        terminal.info.problem = null; // a CLI that outlived its kill has ended after all
        if (this.terminals.get(terminal.info.id) === terminal) this.changed();
      },
      (error) => {
        terminal.info.problem = `could not hand back: ${error instanceof Error ? error.message : error}`;
        if (this.terminals.get(terminal.info.id) === terminal) this.changed();
      },
    );
    return terminal.released;
  }

  private output(terminal: Terminal, chunk: string): void {
    if (this.terminals.get(terminal.info.id) !== terminal) return;
    let scrollback = terminal.scrollback + chunk;
    if (scrollback.length > SCROLLBACK_LIMIT) {
      // From the first whole line kept, or else the first escape sequence (a full-screen CLI
      // redraws with few newlines), so the replay doesn't start inside a sequence.
      scrollback = scrollback.slice(-SCROLLBACK_LIMIT);
      const line = scrollback.indexOf("\n");
      const escape = scrollback.indexOf(ESC);
      if (line >= 0) scrollback = scrollback.slice(line + 1);
      else if (escape >= 0) scrollback = scrollback.slice(escape);
    }
    terminal.scrollback = scrollback;
    this.events.data(terminal.info.id, chunk);
    const notices = terminal.watcher.push(chunk);
    if (notices.length > 0) {
      terminal.info.attention = notices[notices.length - 1];
      this.changed();
    }
  }

  private changed(): void {
    this.events.changed(this.list());
  }

  private shell(): string {
    return this.deps.env.SHELL || (this.deps.platform === "darwin" ? "/bin/zsh" : "/bin/bash");
  }

  /** The app's environment for the shell, without Electron's own variables. ORCH_HOME stays,
   *  so the command run in it uses the app's home; PWD is the directory, as some CLIs take it
   *  from there rather than the cwd (opencode does). */
  private env(cwd: string): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(this.deps.env)) {
      if (value !== undefined && !key.startsWith("ELECTRON_")) env[key] = value;
    }
    return { ...env, PWD: cwd, TERM: "xterm-256color", COLORTERM: "truecolor" };
  }
}
