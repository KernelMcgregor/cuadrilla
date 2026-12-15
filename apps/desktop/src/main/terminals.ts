// The terminals: one shell per agent, opened in its worktree. They live here in the main process
// (ADR 0002), so a reload of the UI or a hidden tab loses nothing: each keeps its latest output
// for a renderer that comes back. OSC 9 and OSC 777 notifications ask for the user's attention.

/** What the manager uses of a node-pty terminal. */
export interface Pty {
  readonly pid: number;
  onData(listener: (chunk: string) => void): void;
  onExit(listener: (event: { exitCode: number }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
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
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}

/** The agent as the manager needs it, from the live state. */
export interface AgentInfo {
  id: string;
  name: string;
  cwd: string | null;
}

/** A terminal as the renderer lists it. */
export interface TerminalInfo {
  id: string;
  agentId: string;
  title: string;
  exited: boolean;
  exitCode: number | null;
  /** The last notification the terminal asked for attention with, until it is seen. */
  attention: string | null;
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
}

export class TerminalManager {
  private terminals = new Map<string, Terminal>();
  private next = 1;

  constructor(
    private deps: TerminalDeps,
    private findAgent: (id: string) => AgentInfo | null,
    private events: TerminalEvents,
  ) {}

  /** The agent's live terminal, or a new shell in its worktree. */
  open(agentId: string): TerminalInfo {
    const live = [...this.terminals.values()].find(
      (terminal) => terminal.info.agentId === agentId && !terminal.info.exited,
    );
    if (live) return { ...live.info };
    const agent = this.findAgent(agentId);
    if (agent === null) throw new Error(`no agent ${agentId}`);
    if (!agent.cwd || !this.deps.isDirectory(agent.cwd)) {
      throw new Error(`${agent.cwd ?? "its directory"} is not a directory`);
    }
    // An exited one of the agent gives way to the new one.
    for (const terminal of this.terminals.values()) {
      if (terminal.info.agentId === agentId) this.terminals.delete(terminal.info.id);
    }
    const pty = this.deps.spawn(this.shell(), [], {
      name: "xterm-256color",
      cwd: agent.cwd,
      env: this.env(),
      cols: 80,
      rows: 24,
    });
    const info: TerminalInfo = {
      id: `t-${this.next++}`,
      agentId,
      title: agent.name,
      exited: false,
      exitCode: null,
      attention: null,
    };
    const terminal: Terminal = { info, pty, scrollback: "", watcher: new OscWatcher() };
    this.terminals.set(info.id, terminal);
    pty.onData((chunk) => this.output(terminal, chunk));
    pty.onExit(({ exitCode }) => {
      if (this.terminals.get(info.id) !== terminal) return;
      info.exited = true;
      info.exitCode = exitCode;
      this.changed();
    });
    this.changed();
    return { ...info };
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

  close(id: string): void {
    const terminal = this.terminals.get(id);
    if (!terminal) return;
    this.terminals.delete(id);
    if (!terminal.info.exited) terminal.pty.kill();
    this.changed();
  }

  closeAll(): void {
    for (const id of [...this.terminals.keys()]) this.close(id);
  }

  private output(terminal: Terminal, chunk: string): void {
    if (this.terminals.get(terminal.info.id) !== terminal) return;
    const scrollback = terminal.scrollback + chunk;
    terminal.scrollback =
      scrollback.length > SCROLLBACK_LIMIT ? scrollback.slice(-SCROLLBACK_LIMIT) : scrollback;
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
   *  so the command run in it uses the app's home. */
  private env(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(this.deps.env)) {
      if (value !== undefined && !key.startsWith("ELECTRON_")) env[key] = value;
    }
    return { ...env, TERM: "xterm-256color", COLORTERM: "truecolor" };
  }
}
