// Dictation (spec item 11): the renderer captures the microphone and sends 16 kHz PCM here,
// which streams it to Deepgram and sends the words back. The API key lives here, encrypted with
// the OS keychain (Electron's safeStorage), and never goes back to the renderer; the renderer's
// CSP stays closed to outside hosts. ADR 0009.

import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Electron's safeStorage, or a fake in the tests. */
export interface Secrets {
  isEncryptionAvailable(): boolean;
  encryptString(text: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/** Longer than any real key: the caller is the renderer, which is not trusted with disk. */
const MAX_KEY = 512;

/** The Deepgram key, encrypted, at <home>/desktop/dictation-key.bin. In the home rather than
 *  Electron's userData, so a development run with a temporary home never touches real state. */
export class KeyStore {
  private readonly file: string;

  constructor(
    private readonly home: string,
    private readonly secrets: Secrets,
  ) {
    this.file = join(home, "desktop", "dictation-key.bin");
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
      throw new Error("That doesn't look like a Deepgram API key.");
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
/** Audio held while the socket opens: about 30 seconds, more than any connection takes. */
const MAX_PENDING = 1024 * 1024;
/** How long a stopped stream waits for Deepgram's last words before it closes. */
export const DRAIN_MS = 3000;

export interface Listener {
  /** The whole transcript so far, each time it changes. */
  text(text: string): void;
  /** The stream ended: stopped (null), or why it failed. Called once. */
  ended(error: string | null): void;
}

/** One dictation: audio in, the transcript out, until it is stopped or fails. */
export class DictationStream {
  private readonly socket: Socket;
  private readonly transcript = new Transcript();
  private pending: ArrayBuffer[] = [];
  private pendingBytes = 0;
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
    this.socket.onopen = () => {
      this.opened = true;
      for (const chunk of this.pending) this.socket.send(chunk);
      this.pending = [];
      if (this.stopping) this.socket.send(JSON.stringify({ type: "CloseStream" }));
    };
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
        return this.end("Couldn't reach Deepgram, or it refused the API key.");
      }
      if (this.stopping || code === 1000) return this.end(null);
      this.end(`Deepgram ended the dictation (${code}${reason ? `: ${reason}` : ""}).`);
    };
  }

  audio(chunk: ArrayBuffer): void {
    if (this.stopping || this.done || chunk.byteLength === 0) return;
    if (this.opened && this.socket.readyState === OPEN) return this.socket.send(chunk);
    if (this.pendingBytes + chunk.byteLength > MAX_PENDING) return;
    this.pending.push(chunk);
    this.pendingBytes += chunk.byteLength;
  }

  /** No more audio: Deepgram finishes what it heard, then the stream ends. */
  stop(): void {
    if (this.stopping || this.done) return;
    this.stopping = true;
    if (this.opened && this.socket.readyState === OPEN) {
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
  keys: { read(): Promise<string | null> };
  open: OpenSocket;
  /** The hints for a new dictation, from the live state as it is then. */
  hints(): string[];
  /** Whether the app may use the microphone, asking the system the first time. */
  microphone(): Promise<boolean>;
}

/** The dictations of the app's windows: one at a time per window, named by an id. */
export class DictationManager {
  private readonly streams = new Map<number, { id: string; stream: DictationStream }>();
  /** Bumped by each start and cancel: a start that waited past a later one opens nothing. */
  private readonly generations = new Map<number, number>();

  constructor(private readonly deps: DictationDeps) {}

  /** Starts the window's dictation, ending one it had; its id. Throws when it can't start. */
  async start(owner: number, listener: (id: string) => Listener): Promise<string> {
    this.cancel(owner);
    const generation = this.generations.get(owner) ?? 0;
    const key = await this.deps.keys.read();
    if (key === null) throw new Error("Dictation needs a Deepgram API key.");
    if (!(await this.deps.microphone())) {
      throw new Error("openfleet may not use the microphone: allow it in the system's settings.");
    }
    // Another start, or the window's close, came while this one waited.
    if (this.generations.get(owner) !== generation) throw new Error("Dictation was cancelled.");
    const id = randomUUID();
    const told = listener(id);
    const stream = new DictationStream(this.deps.open, key, this.deps.hints(), {
      text: told.text,
      ended: (error) => {
        if (this.streams.get(owner)?.id === id) this.streams.delete(owner);
        told.ended(error);
      },
    });
    this.streams.set(owner, { id, stream });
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

  stop(owner: number, id: unknown): void {
    this.find(owner, id)?.stop();
  }

  /** Ends the window's dictation without a word more: the window closed. */
  cancel(owner: number): void {
    this.generations.set(owner, (this.generations.get(owner) ?? 0) + 1);
    this.streams.get(owner)?.stream.cancel();
    this.streams.delete(owner);
  }

  private find(owner: number, id: unknown): DictationStream | undefined {
    const current = this.streams.get(owner);
    return current !== undefined && current.id === id ? current.stream : undefined;
  }
}
