// Dictation (spec item 11): the renderer captures the microphone and sends 16 kHz PCM here,
// which streams it to the Mac's own speech recognition (speech.ts), to Deepgram, or to
// whisper.cpp on this machine (whisper.ts), and sends the words back. The API key lives here, encrypted with the OS keychain (Electron's safeStorage),
// and never goes back to the renderer; the renderer's CSP stays closed to outside hosts.
// ADR 0009 and ADR 0034.

import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { LocalStream, type LocalStatus, type Transcribe } from "./whisper";

/** Electron's safeStorage, or a fake in the tests. */
export interface Secrets {
  isEncryptionAvailable(): boolean;
  encryptString(text: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/** Longer than any real key: the caller is the renderer, which is not trusted with disk. */
const MAX_KEY = 512;

/** An API key, encrypted, at <home>/desktop/<file>: Deepgram's at dictation-key.bin unless told
 *  otherwise. In the home rather than Electron's userData, so a development run with a temporary
 *  home never touches real state. */
export class KeyStore {
  private readonly file: string;

  constructor(
    private readonly home: string,
    private readonly secrets: Secrets,
    /** Whose key it is, and its file's name. */
    private readonly of: { service: string; file: string } = {
      service: "Deepgram",
      file: "dictation-key.bin",
    },
  ) {
    this.file = join(home, "desktop", of.file);
  }

  /** The key, or null when there is none or it can't be decrypted (another machine's, say). */
  async read(): Promise<string | null> {
    let encrypted: Buffer;
    try {
      encrypted = await readFile(this.file);
    } catch {
      return null;
    }
    if (!this.secrets.isEncryptionAvailable()) return null;
    try {
      return this.secrets.decryptString(encrypted) || null;
    } catch {
      return null;
    }
  }

  async has(): Promise<boolean> {
    return (await this.read()) !== null;
  }

  /** Keeps the key, only ever encrypted: with no keychain to encrypt it, it is refused. */
  async save(key: unknown): Promise<void> {
    const text = typeof key === "string" ? key.trim() : "";
    if (text === "" || text.length > MAX_KEY || /\s/.test(text)) {
      throw new Error(`That doesn't look like a ${this.of.service} API key.`);
    }
    if (!this.secrets.isEncryptionAvailable()) {
      throw new Error("This system has no keychain to keep the key in.");
    }
    await mkdir(join(this.home, "desktop"), { recursive: true });
    await writeFile(this.file, this.secrets.encryptString(text), { mode: 0o600 });
    await chmod(this.file, 0o600);
  }

  async clear(): Promise<void> {
    await rm(this.file, { force: true });
  }
}

/** What transcribes: the Mac's own speech recognition, Deepgram, or whisper.cpp on this machine. */
export const ENGINES = ["mac", "deepgram", "local"] as const;
export type Engine = (typeof ENGINES)[number];

/** What Settings shows: the engine chosen, and what each engine has of what it needs. */
export interface DictationSetup {
  engine: Engine;
  /** Whether this computer has speech recognition of its own: a Mac. */
  mac: boolean;
  hasKey: boolean;
  local: LocalStatus;
}

/** Where what stopped a dictation is put right: the system's settings of the microphone, of speech
 *  recognition or of the keyboard's dictation, or Settings > Dictation. */
export type Fix = "microphone" | "speech" | "keyboard" | "settings";

/** The panes of System Settings, by what they fix. */
const PANES: Record<Exclude<Fix, "settings">, string> = {
  microphone: "com.apple.preference.security?Privacy_Microphone",
  speech: "com.apple.preference.security?Privacy_SpeechRecognition",
  keyboard: "com.apple.Keyboard-Settings.extension",
};

/** The address of the pane that puts `fix` right; null for anything else a page may ask for. */
export const systemPane = (fix: unknown): string | null =>
  typeof fix === "string" && Object.hasOwn(PANES, fix)
    ? `x-apple.systempreferences:${PANES[fix as keyof typeof PANES]}`
    : null;

/** Why a dictation could not start, and where to put it right. */
export class DictationError extends Error {
  constructor(
    message: string,
    readonly fix: Fix = "settings",
  ) {
    super(message);
  }
}

/** What the page hears of a start: the new dictation's id, or why there is none. */
export type Started = { id: string } | { error: string; fix: Fix };

/** What a start that something ended meanwhile fails with. */
export const CANCELLED = "Dictation was cancelled.";

/** The engine chosen, at <home>/desktop/dictation.json; the Mac's own until another is chosen. */
export class EngineStore {
  private readonly file: string;

  constructor(private readonly home: string) {
    this.file = join(home, "desktop", "dictation.json");
  }

  async read(): Promise<Engine> {
    try {
      const saved = JSON.parse(await readFile(this.file, "utf8")) as { engine?: unknown };
      return ENGINES.find((each) => each === saved?.engine) ?? "mac";
    } catch {
      return "mac";
    }
  }

  async save(engine: unknown): Promise<void> {
    if (!ENGINES.some((each) => each === engine)) throw new Error(`No engine ${String(engine)}.`);
    await mkdir(join(this.home, "desktop"), { recursive: true });
    await writeFile(this.file, `${JSON.stringify({ engine })}\n`);
  }
}

/** Deepgram reads at most about 500 tokens of key terms. */
const MAX_HINTS = 50;
const MAX_HINT = 40;

/** What the user is likely to say that a speech model wouldn't know: the live state's project
 *  and agent names, and the names of the files agents own, without their extensions. */
export function hintsFrom(state: unknown): string[] {
  const found = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== "string") return;
    const term = value.trim();
    if (term.length >= 2 && term.length <= MAX_HINT) found.add(term);
  };
  const projects = (state as { projects?: unknown } | null)?.projects;
  for (const project of Array.isArray(projects) ? projects : []) {
    add(project?.name);
    for (const agent of Array.isArray(project?.agents) ? project.agents : []) add(agent?.name);
  }
  for (const project of Array.isArray(projects) ? projects : []) {
    for (const agent of Array.isArray(project?.agents) ? project.agents : []) {
      const owned = agent?.owned_paths;
      for (const path of Array.isArray(owned) ? owned : []) {
        if (typeof path !== "string") continue;
        const base = path.split("/").filter(Boolean).pop() ?? "";
        add(base.replace(/\.[^.]*$/, ""));
      }
    }
  }
  return [...found].slice(0, MAX_HINTS);
}

/** The sample rate the renderer sends: what speech models are trained on. */
export const SAMPLE_RATE = 16000;

/** Deepgram's streaming endpoint for 16-bit mono PCM, with interim results and the hints. */
export function listenUrl(hints: string[]): string {
  const query = new URLSearchParams({
    model: "nova-3",
    encoding: "linear16",
    sample_rate: String(SAMPLE_RATE),
    channels: "1",
    interim_results: "true",
    smart_format: "true",
  });
  for (const hint of hints) query.append("keyterm", hint);
  return `wss://api.deepgram.com/v1/listen?${query}`;
}

export type Heard = { text: string; final: boolean };

/** A transcript from one of Deepgram's messages; null for any other message (metadata, say). */
export function parseHeard(data: unknown): Heard | null {
  if (typeof data !== "string") return null;
  let body: unknown;
  try {
    body = JSON.parse(data);
  } catch {
    return null;
  }
  const result = body as {
    type?: unknown;
    is_final?: unknown;
    channel?: { alternatives?: { transcript?: unknown }[] };
  };
  if (result?.type !== "Results") return null;
  const text = result.channel?.alternatives?.[0]?.transcript;
  if (typeof text !== "string") return null;
  return { text: text.trim(), final: result.is_final === true };
}

/** What has been said so far: the final pieces, then the guess at the one still being said. */
export class Transcript {
  private finals: string[] = [];
  private interim = "";

  add(heard: Heard): void {
    if (heard.final) {
      if (heard.text !== "") this.finals.push(heard.text);
      this.interim = "";
    } else {
      this.interim = heard.text;
    }
  }

  get text(): string {
    return [...this.finals, this.interim].filter((piece) => piece !== "").join(" ");
  }
}

/** The part of a WebSocket a stream uses: Node's own, or a fake in the tests. */
export interface Socket {
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  send(data: string | ArrayBuffer): void;
  close(): void;
}
/** Opens a socket to `url`, authenticated by the subprotocols (Deepgram's `token, <key>`). */
export type OpenSocket = (url: string, protocols: string[]) => Socket;

const OPEN = 1;
/** How long a stopped stream waits for the engine's last words before it closes. */
export const DRAIN_MS = 3000;

export interface Listener {
  /** The whole transcript so far, each time it changes. */
  text(text: string): void;
  /** The stream ended: stopped (null), or why it failed. Called once. */
  ended(error: string | null): void;
}

/** One dictation: audio in, the transcript out (to a `Listener`), until it is stopped or fails. */
export interface Stream {
  /** Resolves once it hears; rejects when it can't, or was cancelled before. Until it resolves
   *  the listener is told nothing. */
  readonly ready: Promise<void>;
  audio(chunk: ArrayBuffer): void;
  /** No more audio: the last words come, then the listener's `ended`. */
  stop(): void;
  /** Ends it now, without the last words or a call to the listener (its window is gone). */
  cancel(): void;
}

/** A dictation through Deepgram. */
export class DictationStream implements Stream {
  private readonly socket: Socket;
  private readonly transcript = new Transcript();
  readonly ready: Promise<void>;
  private refused!: (error: Error) => void;
  private opened = false;
  private stopping = false;
  private done = false;
  private drain: ReturnType<typeof setTimeout> | null = null;

  constructor(
    open: OpenSocket,
    key: string,
    hints: string[],
    private readonly listener: Listener,
  ) {
    this.socket = open(listenUrl(hints), ["token", key]);
    this.ready = new Promise((resolve, reject) => {
      this.refused = reject;
      this.socket.onopen = () => {
        this.opened = true;
        resolve();
      };
    });
    this.ready.catch(() => {}); // whoever waits for it hears of it
    this.socket.onmessage = (event) => {
      const heard = parseHeard(event.data);
      if (heard === null) return;
      const before = this.transcript.text;
      this.transcript.add(heard);
      if (this.transcript.text !== before) this.listener.text(this.transcript.text);
    };
    this.socket.onerror = () => {}; // the close that follows says what happened
    this.socket.onclose = ({ code, reason }) => {
      if (!this.opened) {
        this.refused(new DictationError("Couldn't reach Deepgram, or it refused the API key."));
        return;
      }
      if (this.stopping || code === 1000) return this.end(null);
      this.end(`Deepgram ended the dictation (${code}${reason ? `: ${reason}` : ""}).`);
    };
  }

  audio(chunk: ArrayBuffer): void {
    if (this.stopping || this.done || chunk.byteLength === 0) return;
    if (this.socket.readyState === OPEN) this.socket.send(chunk);
  }

  /** No more audio: Deepgram finishes what it heard, then the stream ends. */
  stop(): void {
    if (this.stopping || this.done) return;
    this.stopping = true;
    if (this.socket.readyState === OPEN) {
      this.socket.send(JSON.stringify({ type: "CloseStream" }));
    }
    this.drain = setTimeout(() => {
      this.socket.close();
      this.end(null);
    }, DRAIN_MS);
  }

  /** Ends it now, without the last words or a call to the listener (its window is gone). */
  cancel(): void {
    this.done = true;
    if (this.drain !== null) clearTimeout(this.drain);
    this.refused(new Error(CANCELLED));
    this.socket.close();
  }

  private end(error: string | null): void {
    if (this.done) return;
    this.done = true;
    if (this.drain !== null) clearTimeout(this.drain);
    this.listener.ended(error);
  }
}

export interface DictationDeps {
  engine(): Promise<Engine>;
  keys: { read(): Promise<string | null> };
  open: OpenSocket;
  /** The hints for a new dictation, from the live state as it is then. */
  hints(): string[];
  /** Whether the app may use the microphone, asking the system the first time. */
  microphone(): Promise<boolean>;
  /** whisper.cpp, ready to transcribe; throws, saying what is missing, when it can't be. */
  local(): Promise<Transcribe>;
  /** The Mac's own speech recognition; null on a computer that has none. */
  mac: ((hints: string[], listener: Listener) => Stream) | null;
}

/** The dictations of the app's windows: one at a time per window, named by an id. */
export class DictationManager {
  private readonly streams = new Map<number, { id: string; stream: Stream }>();
  /** Bumped by each start and cancel: a start that waited past a later one opens nothing. */
  private readonly generations = new Map<number, number>();

  constructor(private readonly deps: DictationDeps) {}

  /** Starts the window's dictation, ending one it had; its id. Throws when it can't start. */
  async start(owner: number, listener: (id: string) => Listener): Promise<string> {
    this.cancel(owner);
    const generation = this.generations.get(owner) ?? 0;
    const engine = await this.deps.engine();
    const key = engine === "deepgram" ? await this.deps.keys.read() : null;
    if (engine === "deepgram" && key === null) {
      throw new DictationError("Dictation with Deepgram needs an API key.");
    }
    const { mac } = this.deps;
    if (engine === "mac" && mac === null) {
      throw new DictationError("This computer has no speech recognition of its own.");
    }
    if (!(await this.deps.microphone())) {
      throw new DictationError("cuadrilla may not use the microphone.", "microphone");
    }
    // whisper.cpp loads its model the first time, which can take a few seconds.
    const transcribe = engine === "local" ? await this.deps.local() : null;
    // Another start, or the window's close, came while this one waited.
    if (this.generations.get(owner) !== generation) throw new Error(CANCELLED);
    const id = randomUUID();
    const told = listener(id);
    const ends: Listener = {
      text: told.text,
      ended: (error) => {
        if (this.streams.get(owner)?.id === id) this.streams.delete(owner);
        told.ended(error);
      },
    };
    const hints = this.deps.hints();
    const stream =
      transcribe !== null
        ? new LocalStream(transcribe, hints, ends)
        : key !== null
          ? new DictationStream(this.deps.open, key, hints, ends)
          : mac!(hints, ends);
    this.streams.set(owner, { id, stream });
    try {
      await stream.ready;
    } catch (error) {
      if (this.streams.get(owner)?.id === id) this.streams.delete(owner);
      throw error;
    }
    return id;
  }

  /** A chunk of PCM: an ArrayBuffer, or a view of one as IPC may deliver it. */
  audio(owner: number, id: unknown, chunk: unknown): void {
    let buffer: ArrayBuffer;
    if (chunk instanceof ArrayBuffer) buffer = chunk;
    else if (ArrayBuffer.isView(chunk)) {
      buffer = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice().buffer;
    }
    else return;
    this.find(owner, id)?.audio(buffer);
  }

  /** The dictation's last words come; it is no longer the window's, which may start another. */
  stop(owner: number, id: unknown): void {
    const stream = this.find(owner, id);
    if (stream === undefined) return;
    this.streams.delete(owner);
    stream.stop();
  }

  /** Ends the window's dictation without a word more, also one that still starts: the window
   *  closed, or its user changed their mind. */
  cancel(owner: number): void {
    this.generations.set(owner, (this.generations.get(owner) ?? 0) + 1);
    this.streams.get(owner)?.stream.cancel();
    this.streams.delete(owner);
  }

  private find(owner: number, id: unknown): Stream | undefined {
    const current = this.streams.get(owner);
    return current !== undefined && current.id === id ? current.stream : undefined;
  }
}
