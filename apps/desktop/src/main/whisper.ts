// Local dictation (#267): whisper.cpp on this machine, so nothing leaves it and no key is needed
// (principle 10). The main process runs whisper.cpp's `whisper-server` on 127.0.0.1 with the
// model loaded once, and a `LocalStream` sends it the dictation's PCM: the growing utterance for
// interim text, and each finished piece for the final words. ADR 0009.

import { spawn as spawnProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { access, constants, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { delimiter, join } from "node:path";

import type { Listener, Stream } from "./dictation";

/** The speech model: whisper.cpp's English base model, small enough to transcribe the growing
 *  utterance about every second on a laptop's CPU. Its size and checksum are Hugging Face's. */
export const MODEL = {
  file: "ggml-base.en.bin",
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin",
  bytes: 147964211,
  sha256: "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002",
};

/** The part of fetch these use: the global one, Electron's `net.fetch`, or a fake. */
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The model, downloaded once to <home>/desktop/whisper/. */
export class ModelStore {
  readonly path: string;
  private downloading: Promise<void> | null = null;

  constructor(
    private readonly home: string,
    private readonly fetch: Fetch,
    private readonly model = MODEL,
  ) {
    this.path = join(home, "desktop", "whisper", model.file);
  }

  /** Whether it is there, whole: the checksum was checked when it was downloaded. */
  async has(): Promise<boolean> {
    try {
      return (await stat(this.path)).size === this.model.bytes;
    } catch {
      return false;
    }
  }

  /** Downloads it, telling `progress` the bytes so far; a second call joins the first. */
  download(progress: (received: number, total: number) => void): Promise<void> {
    this.downloading ??= this.fetchModel(progress).finally(() => {
      this.downloading = null;
    });
    return this.downloading;
  }

  private async fetchModel(progress: (received: number, total: number) => void): Promise<void> {
    if (await this.has()) return;
    await mkdir(join(this.home, "desktop", "whisper"), { recursive: true });
    const part = `${this.path}.part`;
    const response = await this.fetch(this.model.url).catch(() => null);
    if (response === null || !response.ok || response.body === null) {
      throw new Error("Couldn't download the speech model: check the network and try again.");
    }
    const hash = createHash("sha256");
    const file = await open(part, "w");
    let received = 0;
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        hash.update(chunk);
        await file.write(chunk);
        received += chunk.byteLength;
        progress(received, this.model.bytes);
      }
    } catch {
      await file.close();
      await rm(part, { force: true });
      throw new Error("The speech model's download broke off: try again.");
    }
    await file.close();
    if (received !== this.model.bytes || hash.digest("hex") !== this.model.sha256) {
      await rm(part, { force: true });
      throw new Error("The downloaded speech model isn't the expected file: try again.");
    }
    await rename(part, this.path);
  }
}

/** whisper.cpp's server program: `whisper-server`, which `brew install whisper-cpp` installs. */
const SERVER = "whisper-server";
/** Where Homebrew puts programs: an app started from the Dock or Finder has a shorter PATH. */
const EXTRA_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];

/** The path of `whisper-server` on the PATH or in Homebrew's folders, or null. */
export async function findServer(
  env: Record<string, string | undefined>,
  platform: string,
  isExecutable: (path: string) => Promise<boolean> = executable,
): Promise<string | null> {
  const name = platform === "win32" ? `${SERVER}.exe` : SERVER;
  const dirs = (env.PATH ?? "").split(delimiter).filter((dir) => dir !== "");
  if (platform !== "win32") dirs.push(...EXTRA_DIRS);
  for (const dir of new Set(dirs)) {
    const path = join(dir, name);
    if (await isExecutable(path)) return path;
  }
  return null;
}

async function executable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** A running `whisper-server`, or a fake in the tests. */
export interface ServerProcess {
  kill(): void;
  /** Calls back once it has exited, with the last line it printed. */
  onExit(callback: (lastLine: string) => void): void;
}

export interface ServerDeps {
  spawn(command: string, args: string[]): ServerProcess;
  fetch: Fetch;
  /** A port nothing listens on. */
  freePort(): Promise<number>;
  sleep(ms: number): Promise<void>;
}

/** How long the model may take to load: a cold disk and a slow machine. */
export const LOAD_MS = 120_000;
const POLL_MS = 250;
/** Longer than any piece takes to transcribe: a hung server fails the dictation. */
export const TRANSCRIBE_MS = 60_000;

/** One `whisper-server` for the app, started by the first local dictation and kept running,
 *  with its model loaded, until the app quits. */
export class WhisperServer {
  private starting: Promise<string> | null = null;
  private process: ServerProcess | null = null;
  private stopped = false;

  constructor(
    private readonly deps: ServerDeps,
    private readonly server: string,
    private readonly model: string,
  ) {}

  /** The server's base URL once it has loaded the model; started if it isn't running. */
  ready(): Promise<string> {
    if (this.stopped) return Promise.reject(new Error("The app is quitting."));
    this.starting ??= this.start().catch((error) => {
      this.starting = null;
      throw error;
    });
    return this.starting;
  }

  /** The words in 16 kHz 16-bit mono PCM, with `prompt` as the context whisper expects. */
  async transcribe(pcm: Uint8Array, prompt: string): Promise<string> {
    const base = await this.ready();
    const form = new FormData();
    form.append("file", new Blob([wav(pcm)], { type: "audio/wav" }), "dictation.wav");
    form.append("response_format", "json");
    form.append("temperature", "0");
    if (prompt !== "") form.append("prompt", prompt);
    let response: Response;
    try {
      response = await this.deps.fetch(`${base}/inference`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(TRANSCRIBE_MS),
      });
    } catch {
      throw new Error("whisper.cpp stopped answering.");
    }
    const body = (await response.json().catch(() => null)) as { text?: unknown; error?: unknown };
    if (!response.ok || typeof body?.text !== "string") {
      const why = typeof body?.error === "string" ? `: ${body.error}` : "";
      throw new Error(`whisper.cpp couldn't transcribe the audio${why}.`);
    }
    return body.text;
  }

  /** Stops the server: the app is quitting. */
  stop(): void {
    this.stopped = true;
    this.process?.kill();
    this.process = null;
  }

  private async start(): Promise<string> {
    const port = await this.deps.freePort();
    const base = `http://127.0.0.1:${port}`;
    const args = ["-m", this.model, "--host", "127.0.0.1", "--port", String(port), "-nt"];
    const child = this.deps.spawn(this.server, args);
    this.process = child;
    let exited: string | null = null;
    child.onExit((lastLine) => {
      exited = lastLine;
      if (this.process === child) {
        this.process = null;
        this.starting = null; // the next dictation starts it again
      }
    });
    const deadline = Date.now() + LOAD_MS;
    while (Date.now() < deadline) {
      if (exited !== null) {
        throw new Error(`whisper.cpp stopped${exited ? `: ${exited}` : ""}.`);
      }
      if (this.stopped) throw new Error("The app is quitting.");
      const status = await this.deps
        .fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) })
        .then((response) => response.status)
        .catch(() => null);
      // 503 while the model loads; an older server without /health listens only once loaded.
      if (status !== null && status !== 503) return base;
      await this.deps.sleep(POLL_MS);
    }
    child.kill();
    throw new Error("whisper.cpp didn't load the speech model in time.");
  }
}

/** What local dictation needs, and whether this machine has it. */
export interface LocalStatus {
  /** The path of `whisper-server`, or null when whisper.cpp isn't installed. */
  server: string | null;
  model: boolean;
  /** The model's size, for the download button. */
  modelBytes: number;
}

/** whisper.cpp for the app: the program found on this machine, the model, and the server. */
export class LocalEngine {
  readonly models: ModelStore;
  private server: WhisperServer | null = null;

  constructor(
    home: string,
    private readonly deps: ServerDeps,
    private readonly find: () => Promise<string | null>,
    download: Fetch = deps.fetch,
  ) {
    this.models = new ModelStore(home, download);
  }

  async status(): Promise<LocalStatus> {
    return { server: await this.find(), model: await this.models.has(), modelBytes: MODEL.bytes };
  }

  /** A transcriber with the model loaded; throws, saying what is missing, when it can't be. */
  async transcriber(): Promise<Transcribe> {
    const program = await this.find();
    if (program === null) {
      throw new Error(
        "Dictation on this machine needs whisper.cpp: install it (brew install whisper-cpp) so " +
          "that whisper-server is on the PATH.",
      );
    }
    if (!(await this.models.has())) {
      throw new Error("Dictation on this machine needs its speech model: download it first.");
    }
    this.server ??= new WhisperServer(this.deps, program, this.models.path);
    const server = this.server;
    await server.ready();
    return (pcm, prompt) => server.transcribe(pcm, prompt);
  }

  /** Stops the server, if one runs: the app is quitting. */
  stop(): void {
    this.server?.stop();
  }
}

/** The real processes, ports and timers. */
export const serverDeps = (fetch: Fetch): ServerDeps => ({
  spawn(command, args) {
    const proc = spawnProcess(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let last = "";
    const keep = (data: Buffer) => {
      const lines = data.toString().split("\n").map((line) => line.trim()).filter(Boolean);
      if (lines.length > 0) last = lines.at(-1)!.slice(0, 200);
    };
    proc.stdout?.on("data", keep);
    proc.stderr?.on("data", keep);
    let exited = false;
    const waiting: ((lastLine: string) => void)[] = [];
    const done = () => {
      if (exited) return;
      exited = true;
      for (const callback of waiting.splice(0)) callback(last);
    };
    proc.on("exit", done);
    proc.on("error", (error) => {
      last = error.message;
      done();
    });
    return {
      kill: () => {
        if (!exited) proc.kill();
      },
      onExit(callback) {
        if (exited) callback(last);
        else waiting.push(callback);
      },
    };
  },
  fetch,
  freePort: () =>
    new Promise((resolve, reject) => {
      const probe = createServer();
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", () => {
        const address = probe.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        probe.close(() => resolve(port));
      });
    }),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

/** A WAV file of 16 kHz 16-bit mono PCM: what whisper-server reads without ffmpeg. */
export function wav(pcm: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(out.buffer);
  const text = (offset: number, value: string) =>
    [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + pcm.byteLength, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true); // the format chunk's size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // one channel
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true); // bytes a second
  view.setUint16(32, 2, true); // bytes a sample
  view.setUint16(34, 16, true); // bits a sample
  text(36, "data");
  view.setUint32(40, pcm.byteLength, true);
  out.set(pcm, 44);
  return out;
}

/** whisper's text without what it adds for sounds that aren't words: `[BLANK_AUDIO]`,
 *  `(wind blowing)`, `*laughs*`, `♪`. */
export function cleanText(text: string): string {
  return text
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|♪/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The sample rate the renderer sends (dictation.ts). */
const SAMPLE_RATE = 16000;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;
/** How often the stream looks for new audio to transcribe. */
export const TICK_MS = 500;
/** New audio it takes for another interim guess: whisper is slow on what it heard already. */
const INTERIM_STEP = BYTES_PER_SECOND / 2;
/** Less audio than this is too short for whisper to say anything sensible about. */
const MIN_BYTES = BYTES_PER_SECOND / 4;
/** Speech longer than this is cut, at its quietest moment near the end, into a final piece:
 *  each guess transcribes the piece again, and whisper reads 30 seconds at most. */
export const PIECE_BYTES = BYTES_PER_SECOND * 20;
/** Where to look for the quiet moment: the last seconds of the piece, in steps of 100 ms. */
const CUT_SEARCH = BYTES_PER_SECOND * 3;
const CUT_STEP = BYTES_PER_SECOND / 10;
/** Quieter than this (RMS of 16-bit samples, about -50 dBFS) is silence: whisper would make
 *  words up for it ("Thank you."). */
const SILENCE_RMS = 100;
/** whisper's prompt holds about 220 tokens and keeps its end: the hints, then what was said. */
const PROMPT_HINTS = 600;
const PROMPT_SAID = 300;

/** The root mean square of 16-bit little-endian samples. */
export function rms(pcm: Uint8Array): number {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const samples = Math.floor(pcm.byteLength / 2);
  if (samples === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples; i++) sum += view.getInt16(i * 2, true) ** 2;
  return Math.sqrt(sum / samples);
}

/** Where to cut a long piece: the start of its quietest 100 ms in the last seconds. */
export function quietCut(pcm: Uint8Array): number {
  let best = pcm.byteLength;
  let quietest = Infinity;
  const from = Math.max(0, pcm.byteLength - CUT_SEARCH);
  for (let at = from; at + CUT_STEP <= pcm.byteLength; at += CUT_STEP) {
    const level = rms(pcm.subarray(at, at + CUT_STEP));
    if (level < quietest) {
      quietest = level;
      best = at;
    }
  }
  return best;
}

export type Transcribe = (pcm: Uint8Array, prompt: string) => Promise<string>;

/** One local dictation: the PCM of the piece being said, transcribed again as it grows for the
 *  interim text, and the finished pieces transcribed once more, in order, for the final words. */
export class LocalStream implements Stream {
  /** At once: the server had loaded its model before (`LocalEngine.transcriber`). */
  readonly ready = Promise.resolve();
  private piece = new Uint8Array(BYTES_PER_SECOND * 4);
  private pieceBytes = 0;
  /** The piece's length at the last interim guess. */
  private guessedAt = 0;
  /** Counts the cuts: a guess made before one covers audio a final piece now holds. */
  private cuts = 0;
  private readonly finished: Uint8Array[] = [];
  private readonly finals: string[] = [];
  private interim = "";
  private busy = false;
  private stopping = false;
  private done = false;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly hints: string;

  constructor(
    private readonly transcribe: Transcribe,
    hints: string[],
    private readonly listener: Listener,
  ) {
    this.hints = hints.join(", ").slice(0, PROMPT_HINTS);
    this.timer = setInterval(() => void this.pump(), TICK_MS);
  }

  audio(chunk: ArrayBuffer): void {
    if (this.stopping || this.done || chunk.byteLength === 0) return;
    const bytes = new Uint8Array(chunk);
    if (this.pieceBytes + bytes.byteLength > this.piece.byteLength) {
      const grown = new Uint8Array(Math.max(this.piece.byteLength * 2, this.pieceBytes + bytes.byteLength));
      grown.set(this.piece.subarray(0, this.pieceBytes));
      this.piece = grown;
    }
    this.piece.set(bytes, this.pieceBytes);
    this.pieceBytes += bytes.byteLength;
    if (this.pieceBytes >= PIECE_BYTES) this.cut();
  }

  /** No more audio: the rest is transcribed, then the stream ends. */
  stop(): void {
    if (this.stopping || this.done) return;
    this.stopping = true;
    clearInterval(this.timer);
    if (this.pieceBytes > 0) this.cut(this.pieceBytes);
    void this.pump();
  }

  /** Ends it now, without the last words or a call to the listener (its window is gone). */
  cancel(): void {
    this.done = true;
    clearInterval(this.timer);
  }

  /** Moves the piece up to `at` (by default, its quietest moment near the end) to the queue
   *  of finished pieces; the rest starts the next piece. */
  private cut(at = quietCut(this.piece.subarray(0, this.pieceBytes))): void {
    const position = at - (at % 2);
    this.finished.push(this.piece.slice(0, position));
    const rest = this.piece.slice(position, this.pieceBytes);
    this.piece = new Uint8Array(Math.max(rest.byteLength, BYTES_PER_SECOND * 4));
    this.piece.set(rest);
    this.pieceBytes = rest.byteLength;
    this.guessedAt = 0;
    this.cuts++;
  }

  /** One transcription at a time: the next finished piece, else a guess at the piece being
   *  said once it has grown enough; stopped, with nothing left, the stream ends. */
  private async pump(): Promise<void> {
    if (this.busy || this.done) return;
    let pcm: Uint8Array;
    let final: boolean;
    if (this.finished.length > 0) {
      pcm = this.finished.shift()!;
      final = true;
    } else if (this.stopping) {
      return this.end(null);
    } else if (this.pieceBytes >= MIN_BYTES && this.pieceBytes - this.guessedAt >= INTERIM_STEP) {
      pcm = this.piece.slice(0, this.pieceBytes);
      this.guessedAt = this.pieceBytes;
      final = false;
    } else {
      return;
    }
    const cuts = this.cuts;
    let text = "";
    if (pcm.byteLength >= MIN_BYTES && rms(pcm) >= SILENCE_RMS) {
      this.busy = true;
      try {
        text = cleanText(await this.transcribe(pcm, this.prompt()));
      } catch (error) {
        this.busy = false;
        return this.end(error instanceof Error ? error.message : String(error));
      }
      this.busy = false;
      if (this.done) return;
    }
    const before = this.text;
    if (final) {
      if (text !== "") this.finals.push(text);
      // The guess covered this piece; the next guess covers what follows it.
      if (this.finished.length === 0) this.interim = "";
    } else if (this.cuts === cuts) {
      this.interim = text;
    } // else a final piece took the audio guessed at: its words would show twice

    if (this.text !== before) this.listener.text(this.text);
    // The queue may hold more, or the stream may have been stopped meanwhile.
    if (this.finished.length > 0 || this.stopping) void this.pump();
  }

  private prompt(): string {
    const said = this.finals.join(" ").slice(-PROMPT_SAID);
    return [this.hints, said].filter((part) => part !== "").join(". ");
  }

  private get text(): string {
    return [...this.finals, this.interim].filter((piece) => piece !== "").join(" ");
  }

  private end(error: string | null): void {
    if (this.done) return;
    this.done = true;
    clearInterval(this.timer);
    this.listener.ended(error);
  }
}
