// A stand-in for `window.openfleet.dictation`: it keeps a key as the main process would, records
// the audio and stops, and lets a test say what was heard and end a dictation.

import type { OpenfleetApi } from "../../src/preload";

export interface FakeDictation {
  api: OpenfleetApi["dictation"];
  key: string | null;
  /** The dictations started, by id, in order. */
  started: string[];
  stopped: string[];
  audio: { id: string; bytes: number }[];
  /** What `start` throws next, once. */
  failStart: Error | null;
  /** The transcript so far of the last dictation, as the main process sends it. */
  hear(text: string): void;
  /** Ends the last dictation: stopped (null), or why it failed. */
  end(error?: string | null): void;
}

export function fakeDictation(key: string | null = "dg-secret-123"): FakeDictation {
  const texts = new Set<(id: string, text: string) => void>();
  const ends = new Set<(id: string, error: string | null) => void>();
  const fake: FakeDictation = {
    api: null as never,
    key,
    started: [],
    stopped: [],
    audio: [],
    failStart: null,
    hear: (text) => texts.forEach((listener) => listener(fake.started.at(-1)!, text)),
    end: (error = null) => ends.forEach((listener) => listener(fake.started.at(-1)!, error)),
  };
  fake.api = {
    hasKey: async () => fake.key !== null,
    saveKey: async (next) => {
      if (next.trim() === "") throw new Error("That doesn't look like a Deepgram API key.");
      fake.key = next.trim();
    },
    forgetKey: async () => {
      fake.key = null;
    },
    start: async () => {
      if (fake.failStart !== null) {
        const failure = fake.failStart;
        fake.failStart = null;
        throw failure;
      }
      const id = `d-${fake.started.length + 1}`;
      fake.started.push(id);
      return id;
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
