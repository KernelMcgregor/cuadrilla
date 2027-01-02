// Dictation with the Mac's own speech recognition, on the Mac alone: the default engine (ADR
// 0034). Apple's Speech framework has no way in from JavaScript, so each dictation runs a small
// helper bundled with the app (native/speech/main.swift, which has the protocol): PCM on its
// stdin, a line of JSON on its stdout for each thing it heard.

import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { CANCELLED, DictationError, DRAIN_MS, type Listener, type Stream } from "./dictation";

/** The helper's process, or a fake in the tests. */
export interface Helper {
  write(pcm: Uint8Array): void;
  /** No more audio. */
  end(): void;
  kill(): void;
  onLine(callback: (line: string) => void): void;
  /** Calls back once it has exited, or could not be started. */
  onExit(callback: () => void): void;
}

const HELPER = "cuadrilla-speech";

/** Where the helper is; null elsewhere than on a Mac. `scripts/build-speech.mjs` builds it. */
export function helperPath(
  platform: string,
  { packaged, resources, app }: { packaged: boolean; resources: string; app: string },
): string | null {
  if (platform !== "darwin") return null;
  return packaged ? join(resources, "bin", HELPER) : join(app, "build", "speech", HELPER);
}

export function runHelper(path: string, hints: string[]): Helper {
  const child = spawn(path, [JSON.stringify(hints)], { stdio: ["pipe", "pipe", "ignore"] });
  child.stdin.on("error", () => {}); // it exited: `close` says so
  child.on("error", () => {}); // it never ran: `close` follows
  return {
    write: (pcm) => void child.stdin.write(pcm),
    end: () => child.stdin.end(),
    kill: () => void child.kill(),
    onLine: (callback) => void createInterface({ input: child.stdout }).on("line", callback),
    onExit: (callback) => void child.on("close", callback),
  };
}

const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** What was said, utterance by utterance. After an utterance ends the Mac starts the next one from
 *  nothing, or, in some versions of macOS, goes on with the same text. */
export class Utterances {
  private readonly said: string[] = [];
  private current = "";
  private ended = false;

  hear(text: string, ended: boolean): void {
    if (text === "") return;
    if (this.ended && !bare(text).startsWith(bare(this.current))) this.next();
    this.current = text;
    this.ended = ended;
  }

  /** What follows is a new utterance. */
  next(): void {
    if (this.current !== "") this.said.push(this.current);
    this.current = "";
    this.ended = false;
  }

  get text(): string {
    return [...this.said, this.current].filter((each) => each !== "").join(" ");
  }
}

/** Why the helper could not listen, and where to put it right. */
function failure(why: unknown, message: unknown): DictationError {
  if (why === "denied") {
    return new DictationError("cuadrilla may not use speech recognition.", "speech");
  }
  if (why === "language") {
    return new DictationError(
      "This Mac needs Dictation turned on to recognize your language.",
      "keyboard",
    );
  }
  const detail = typeof message === "string" && message !== "" ? `: ${message}` : ".";
  return new DictationError(`The Mac's speech recognition stopped${detail}`);
}

/** A dictation through the helper. */
export class MacStream implements Stream {
  readonly ready: Promise<void>;
  private readonly heard = new Utterances();
  private listening = false;
  private stopping = false;
  private done = false;
  private drain: ReturnType<typeof setTimeout> | null = null;
  private opened!: () => void;
  private refused!: (error: Error) => void;

  constructor(
    private readonly helper: Helper,
    private readonly listener: Listener,
  ) {
    this.ready = new Promise((resolve, reject) => {
      this.opened = resolve;
      this.refused = reject;
    });
    this.ready.catch(() => {}); // whoever waits for it hears of it
    helper.onLine((line) => this.hear(line));
    helper.onExit(() => this.end(this.stopping ? null : failure(null, null)));
  }

  audio(chunk: ArrayBuffer): void {
    if (!this.stopping && !this.done) this.helper.write(new Uint8Array(chunk));
  }

  stop(): void {
    if (this.stopping || this.done) return;
    this.stopping = true;
    this.helper.end();
    this.drain = setTimeout(() => {
      this.end(null);
      this.helper.kill();
    }, DRAIN_MS);
  }

  cancel(): void {
    this.finish();
    this.refused(new Error(CANCELLED));
    this.helper.kill();
  }

  private hear(line: string): void {
    if (this.done) return;
    let said: { type?: unknown; text?: unknown; ended?: unknown; why?: unknown; message?: unknown };
    try {
      said = JSON.parse(line) ?? {};
    } catch {
      return;
    }
    if (said.type === "ready") {
      this.listening = true;
      this.opened();
    } else if (said.type === "text" && typeof said.text === "string") {
      const before = this.heard.text;
      this.heard.hear(said.text.trim(), said.ended === true);
      if (this.heard.text !== before) this.listener.text(this.heard.text);
    } else if (said.type === "next") {
      this.heard.next();
    } else if (said.type === "done") {
      this.end(null);
    } else if (said.type === "failed") {
      this.end(failure(said.why, said.message));
    }
  }

  private finish(): void {
    this.done = true;
    if (this.drain !== null) clearTimeout(this.drain);
  }

  private end(error: DictationError | null): void {
    if (this.done) return;
    this.finish();
    if (this.listening) this.listener.ended(error?.message ?? null);
    else this.refused(error ?? new Error(CANCELLED));
  }
}
