// A stand-in for `window.openfleet.dictation`: it keeps a key and the engine chosen as the main
// process would, says whether whisper.cpp and its model are there, records the audio and stops,
// and lets a test say what was heard, end a dictation and finish the model's download.

import type { Engine, Fix } from "../../src/main/dictation";
import type { OpenfleetApi } from "../../src/preload";

export interface FakeDictation {
  api: OpenfleetApi["dictation"];
  key: string | null;
  engine: Engine;
  /** Whether this computer has speech recognition of its own. */
  mac: boolean;
  /** The path of whisper-server, or null when whisper.cpp isn't installed. */
  server: string | null;
  model: boolean;
  /** The dictations started, by id, in order. */
  started: string[];
  stopped: string[];
  /** How often a dictation was given up. */
  cancelled: number;
  /** The panes of System Settings opened. */
  opened: Fix[];
  audio: { id: string; bytes: number }[];
  /** Why `start` can't start the next one, once. */
  failStart: { error: string; fix: Fix } | null;
  /** The transcript so far of the last dictation, or of `id`, as the main process sends it. */
  hear(text: string, id?: string): void;
  /** Ends the last dictation: stopped (null), or why it failed. */
  end(error?: string | null): void;
  /** Tells how far the model's download has come. */
  downloaded(received: number): void;
  /** Ends the model's download: done (null), or why it failed. */
  finishDownload(error?: string | null): void;
}

export const MODEL_BYTES = 147964211;

export function fakeDictation(key: string | null = "dg-secret-123"): FakeDictation {
  const texts = new Set<(id: string, text: string) => void>();
  const ends = new Set<(id: string, error: string | null) => void>();
  const downloads = new Set<(received: number, total: number) => void>();
  let finish: ((error: string | null) => void) | null = null;
  const fake: FakeDictation = {
    api: null as never,
    key,
    engine: "mac",
    mac: true,
    server: null,
    model: false,
    started: [],
    stopped: [],
    cancelled: 0,
    opened: [],
    audio: [],
    failStart: null,
    hear: (text, id = fake.started.at(-1)!) => texts.forEach((listener) => listener(id, text)),
    end: (error = null) => ends.forEach((listener) => listener(fake.started.at(-1)!, error)),
    downloaded: (received) => downloads.forEach((listener) => listener(received, MODEL_BYTES)),
    finishDownload: (error = null) => finish?.(error),
  };
  fake.api = {
    setup: async () => ({
      engine: fake.engine,
      mac: fake.mac,
      hasKey: fake.key !== null,
      local: { server: fake.server, model: fake.model, modelBytes: MODEL_BYTES },
    }),
    setEngine: async (engine) => {
      fake.engine = engine;
    },
    saveKey: async (next) => {
      if (next.trim() === "") throw new Error("That doesn't look like a Deepgram API key.");
      fake.key = next.trim();
    },
    forgetKey: async () => {
      fake.key = null;
    },
    downloadModel: () =>
      new Promise((resolve, reject) => {
        finish = (error) => {
          finish = null;
          if (error !== null) return reject(new Error(error));
          fake.model = true;
          resolve();
        };
      }),
    onDownload(callback) {
      downloads.add(callback);
      return () => downloads.delete(callback);
    },
    start: async () => {
      if (fake.failStart !== null) {
        const failure = fake.failStart;
        fake.failStart = null;
        return failure;
      }
      const id = `d-${fake.started.length + 1}`;
      fake.started.push(id);
      return { id };
    },
    cancel: () => {
      fake.cancelled++;
    },
    openSystem: async (fix) => {
      fake.opened.push(fix);
    },
    audio: (id, pcm) => fake.audio.push({ id, bytes: pcm.byteLength }),
    stop: (id) => fake.stopped.push(id),
    onText(callback) {
      texts.add(callback);
      return () => texts.delete(callback);
    },
    onEnded(callback) {
      ends.add(callback);
      return () => ends.delete(callback);
    },
  };
  return fake;
}
