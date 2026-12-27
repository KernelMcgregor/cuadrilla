// The terminals: your shells, as many as you open in an agent's worktree, each named by the
// program that runs in it, one per run command of the project (ADR 0029), and one take-over per agent (its conversation driven interactively
// while agentd holds its turns, ADR 0005). They live here in
// the main process (ADR 0002), so a reload of the UI or a hidden tab loses nothing: each keeps
// its latest output for a renderer that comes back. OSC 9 and OSC 777 notifications ask for the
// user's attention.

/** What the manager uses of a node-pty terminal. */
export interface Pty {
  readonly pid: number;
  /** The name of the program in the foreground: cheap to read, but without its arguments. */
  readonly process: string;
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
  /** The command line of the program in the foreground of the shell with this pid; null while
   *  the shell itself waits at its prompt, and "" for a program whose command can't be read. */
  foreground(pid: number): Promise<string | null>;
  /** Whether a process of the terminal started with this pid is left: it leads their group. */
  groupAlive(pid: number): boolean;
  /** Signals all of them. */
  killGroup(pid: number, signal: string): void;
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
  /** The project's confirmed run commands, or the one named, as the agent's chat runs them.
   *  Throws agentd's refusal (none confirmed yet, no folder to run one in). */
  runCommands(agentId: string, name?: string): Promise<RunCommand[]>;
}

/** A run command as a chat runs it (`commands_to_run` in agentd's core/run_commands.py). */
export interface RunCommand {
  name: string;
  /** A line for the shell. */
  command: string;
  cwd: string;
  env: Record<string, string>;
}

/** A terminal as the renderer lists it. */
export interface TerminalInfo {
  id: string;
  agentId: string;
  /** A shell in the agent's worktree, a run command of the project, or its conversation taken
   *  over. */
  kind: "shell" | "run" | "takeover";
  /** A shell's: the program that runs in it (`pnpm dev`), else the shell's own name. A run
   *  command's: its name. */
  title: string;
  /** The agent whose worktree it is in. */
  agentName: string;
  /** The repository a shell was opened in, in a folder of several; a run command's line. */
  repo: string | null;
  command: string | null;
  /** Its directory, with the home directory as `~`. */
  where: string;
  /** A program runs in it: not only the shell at its prompt. */
  busy: boolean;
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

/** Whether the live state says that the agent was archived or deleted. One without projects says
 *  nothing of it, nor does an empty one. */
export function agentGone(state: unknown, id: string): boolean {
  const { projects, archived } = (state ?? {}) as { projects?: unknown; archived?: unknown };
  if (!Array.isArray(projects) || projects.length === 0) return false;
  return (Array.isArray(archived) && archived.includes(id)) || findAgent(state, id) === null;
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
/** How often the rest of a run command's processes are looked at, once its shell has ended. */
export const GROUP_POLL_MS = 50;
/** How long Open terminal waits for a new agent's worktree, and how often it looks. */
export const WORKTREE_WAIT_MS = 10_000;
export const WORKTREE_POLL_MS = 250;

/** How much output each terminal keeps for a renderer that comes back, in characters. */
export const SCROLLBACK_LIMIT = 256 * 1024;
const OSC_LIMIT = 4096;
/** How long after a terminal's output its program is looked at: a command has started by then. */
export const PROGRAM_WAIT_MS = 400;

const ESC = "\x1b";
const OSC = `${ESC}]`;
const BEL = "\x07";
const ST = `${ESC}\\`;
/** Clears a terminal and what it scrolled by. */
const RESET = `${ESC}c`;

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

const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Programs that run a script: the script is what the user typed (`node …/bin/pnpm dev`). */
const INTERPRETER = /^(?:node|bun|deno|ruby|perl|python[\d.]*|(?:ba|z|da|k)?sh)$/i;

/** A command line as its user would name it, in three words at most: without directories, nor the
 *  interpreter of a script. It ends at the first option, address or assignment, as those can
 *  hold a password. */
export function programName(command: string): string {
  if (command.trim() === "") return "";
  const words = command.trim().split(/\s+/);
  if (words.length > 1 && INTERPRETER.test(base(words[0])) && words[1].includes("/")) words.shift();
  const rest = words.slice(1, 3);
  const end = rest.findIndex((word) => /^-|[:=@]/.test(word));
  return [base(words[0]).replace(/^-/, ""), ...(end < 0 ? rest : rest.slice(0, end))].join(" ");
}

/** The path with the home directory as `~`. */
export function underHome(path: string, home: string | undefined): string {
  if (!home || home === "/") return path;
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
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
  /** The program last seen in it, by its short name, and whether a command was entered since. */
  program: string;
  entered: boolean;
  /** A look at its program is due. */
  looking: boolean;
  /** Its last size, for the one that takes its place. */
  size: { cols: number; rows: number };
}

export class TerminalManager {
  private terminals = new Map<string, Terminal>();
  private next = 1;
  /** Run commands that were closed and are still ending: they may hold their ports. */
  private ending = new Set<Promise<unknown>>();

  constructor(
    private deps: TerminalDeps,
    private findAgent: (id: string) => AgentInfo | null,
    private driver: TakeoverDriver,
    private events: TerminalEvents,
  ) {}

  /** The agent's live shell (the newest), or a new one in its worktree; with `another`, always a
   *  new one. A new agent's worktree may not be made yet (the live state names it first): it
   *  waits up to WORKTREE_WAIT_MS for it. `repo`: in that repository of a folder of several. */
  async open(agentId: string, another = false, repo: string | null = null): Promise<TerminalInfo> {
    if (repo !== null && (repo.includes("/") || repo.startsWith("."))) {
      throw new Error(`no repository ${repo}`);
    }
    const live = another ? undefined : this.live(agentId, "shell");
    if (live) return { ...live.info };
    const agent = await this.settled(agentId);
    const chat = await this.chatEnvironment(agentId);
    // Another open may have started its shell meanwhile.
    const started = another ? undefined : this.live(agentId, "shell");
    if (started) return { ...started.info };
    this.checkWorktree(agent);
    const cwd = repo === null ? agent.cwd! : `${agent.cwd}/${repo}`;
    this.checkDirectory(cwd);
    return this.start(agent, "shell", this.shell(), [], cwd, chat, { beside: another, repo });
  }

  /** Runs the project's confirmed run commands in the agent's worktree, each in a terminal of its
   *  own; one that runs already is left alone, one that ended starts again in its place. */
  async run(agentId: string): Promise<void> {
    const agent = await this.settled(agentId);
    this.checkWorktree(agent);
    await Promise.all(this.ending);
    for (const each of await this.driver.runCommands(agentId)) {
      const before = this.command(agentId, each.name);
      if (before === undefined || before.ended) this.startCommand(agent, each, before);
    }
  }

  /** Ends a run command, if it still runs, and starts it again in the same terminal, as the
   *  project has it now. */
  async restart(id: string): Promise<void> {
    const terminal = this.terminals.get(id);
    if (terminal?.info.kind !== "run") return;
    const { agentId, title } = terminal.info;
    const agent = this.findAgent(agentId);
    if (agent === null) throw new Error(`no agent ${agentId}`);
    // Asked before it ends: a command that is no longer the project's keeps running.
    await this.driver.runCommands(agentId, title);
    if (!(await this.endCommand(terminal))) throw new Error(`${title} did not end`);
    // Again, now that its port is free.
    const [command] = await this.driver.runCommands(agentId, title);
    // Closed, or started again by another click, meanwhile.
    if (command === undefined || this.terminals.get(id) !== terminal) return;
    this.startCommand(agent, command, terminal);
  }

  /** Closes the run commands of the agents that are gone: a chat's servers end with it. */
  closeCommands(gone: (agentId: string) => boolean): void {
    for (const { info } of [...this.terminals.values()]) {
      if (info.kind === "run" && gone(info.agentId)) void this.close(info.id);
    }
  }

  private command(agentId: string, name: string): Terminal | undefined {
    return [...this.terminals.values()].find(
      ({ info }) => info.kind === "run" && info.agentId === agentId && info.title === name,
    );
  }

  private startCommand(agent: AgentInfo, command: RunCommand, before?: Terminal): void {
    this.start(agent, "run", this.shell(), ["-c", command.command], command.cwd, command.env, {
      beside: true,
      command,
      before,
    });
  }

  /** The agent, once its worktree is there or has been waited for. */
  private async settled(agentId: string): Promise<AgentInfo> {
    let agent = this.findAgent(agentId);
    if (agent === null) throw new Error(`no agent ${agentId}`);
    for (let waited = 0; !this.isDirectory(agent.cwd) && waited < WORKTREE_WAIT_MS; ) {
      await this.deps.wait(WORKTREE_POLL_MS);
      waited += WORKTREE_POLL_MS;
      agent = this.findAgent(agentId);
      if (agent === null) throw new Error(`no agent ${agentId}`);
    }
    return agent;
  }

  private checkWorktree(agent: AgentInfo): void {
    if (this.isDirectory(agent.cwd)) return;
    const where = agent.cwd ?? "its directory";
    throw new Error(`${where} is not a directory yet: its worktree may still be being created`);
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
      if (argv.length === 0) throw new Error("The service gave no command to run");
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
    if (!terminal || terminal.info.exited) return;
    if (/[\r\n\x03\x04\x1a]/.test(data)) terminal.entered = true;
    terminal.pty.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const terminal = this.terminals.get(id);
    if (!terminal || cols <= 0 || rows <= 0) return;
    terminal.size = { cols, rows };
    if (!terminal.info.exited) terminal.pty.resize(cols, rows);
  }

  seen(id: string): void {
    const terminal = this.terminals.get(id);
    if (terminal?.info.attention) {
      terminal.info.attention = null;
      this.changed();
    }
  }

  /** Close a terminal: its process is ended, a run command's by force if it must. A take-over resolves once its CLI has exited and
   *  the agent is handed back; a CLI that not even SIGKILL ends leaves the agent paused. */
  close(id: string): Promise<void> {
    const terminal = this.terminals.get(id);
    if (!terminal) return Promise.resolve();
    this.terminals.delete(id);
    if (terminal.info.kind === "run") {
      const ended = this.endCommand(terminal).then(() => void this.ending.delete(ended));
      this.ending.add(ended);
      this.changed();
      return ended;
    }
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
    return [...this.terminals.values()].findLast(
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
    {
      beside = false,
      repo = null,
      command = null,
      before,
    }: {
      beside?: boolean;
      repo?: string | null;
      command?: RunCommand | null;
      /** The run command's last terminal, which this one takes the place of. */
      before?: Terminal;
    } = {},
  ): TerminalInfo {
    const size = before?.size ?? { cols: 80, rows: 24 };
    const pty = this.deps.spawn(file, args, {
      name: "xterm-256color",
      cwd,
      env: { ...this.env(cwd), ...chat },
      ...size,
    });
    // The exited ones of the agent and kind give way to the new one, unless it is another beside
    // them, whose output you may still want.
    for (const terminal of this.terminals.values()) {
      const { agentId, exited } = terminal.info;
      if (agentId === agent.id && terminal.info.kind === kind && exited && !beside) {
        this.terminals.delete(terminal.info.id);
      }
    }
    const info: TerminalInfo = {
      id: before?.info.id ?? `t-${this.next++}`,
      agentId: agent.id,
      kind,
      title: command?.name ?? (kind === "takeover" ? `${agent.name} (take-over)` : base(file)),
      repo,
      command: command?.command ?? null,
      agentName: agent.name,
      where: underHome(cwd, this.deps.env.HOME),
      busy: kind !== "shell",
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
      program: pty.process,
      entered: false,
      looking: false,
      size,
    };
    this.terminals.set(info.id, terminal);
    pty.onData((chunk) => this.output(terminal, chunk));
    pty.onExit(({ exitCode }) => {
      terminal.ended = true;
      exited();
      void this.release(terminal);
      if (this.terminals.get(info.id) !== terminal || info.exited) return;
      info.exited = true;
      info.busy = false;
      info.exitCode = exitCode;
      this.changed();
    });
    // What was typed for it, as a shell would show it; a view of the one before starts anew.
    if (command !== null) {
      this.output(terminal, `${before === undefined ? "" : RESET}$ ${command.command}\r\n`);
    }
    this.changed();
    return { ...info };
  }

  /** Waits for a terminal told to end, and kills it when it doesn't. Whether it has ended. */
  private async end(terminal: Terminal): Promise<boolean> {
    const ended = (ms: number) =>
      Promise.race([terminal.exit.then(() => true), this.deps.wait(ms).then(() => false)]);
    if (!terminal.ended && !(await ended(CLOSE_GRACE_MS))) {
      terminal.pty.kill("SIGKILL");
      await ended(KILL_GRACE_MS);
    }
    return terminal.ended;
  }

  /** Ends a run command with all it started: a server may outlive the script that started it, and
   *  its port with it. Whether they have ended. */
  private async endCommand(terminal: Terminal): Promise<boolean> {
    if (terminal.ended) return true; // its pid may be another's by now
    const { pid } = terminal.pty;
    this.deps.killGroup(pid, "SIGHUP");
    if (!(await this.end(terminal))) return false;
    for (let waited = 0; this.deps.groupAlive(pid); waited += GROUP_POLL_MS) {
      if (waited === CLOSE_GRACE_MS) this.deps.killGroup(pid, "SIGKILL");
      if (waited >= CLOSE_GRACE_MS + KILL_GRACE_MS) return false;
      await this.deps.wait(GROUP_POLL_MS);
    }
    return true;
  }

  private async endTakeover(terminal: Terminal): Promise<void> {
    if (await this.end(terminal)) {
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
    void this.look(terminal);
    const notices = terminal.watcher.push(chunk);
    if (notices.length > 0) {
      terminal.info.attention = notices[notices.length - 1];
      this.changed();
    }
  }

  /** Names a shell by its program, a moment after output: a command that starts or ends writes
   *  some. Asked again only when a command was entered or the program is another one, so a
   *  server that logs all day costs nothing. */
  private async look(terminal: Terminal): Promise<void> {
    if (terminal.info.kind !== "shell" || terminal.looking) return;
    terminal.looking = true;
    await this.deps.wait(PROGRAM_WAIT_MS);
    terminal.looking = false;
    const program = terminal.pty.process;
    if (terminal.ended || (!terminal.entered && program === terminal.program)) return;
    terminal.entered = false;
    terminal.program = program;
    const command = await this.deps.foreground(terminal.pty.pid).catch(() => null);
    if (terminal.ended || this.terminals.get(terminal.info.id) !== terminal) return;
    const title = (command !== null && programName(command || program)) || base(this.shell());
    const busy = command !== null;
    if (title === terminal.info.title && busy === terminal.info.busy) return;
    Object.assign(terminal.info, { title, busy });
    this.changed();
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
