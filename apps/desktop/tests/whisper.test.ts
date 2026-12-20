import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Listener } from "../src/main/dictation";
import {
  cleanText,
  findServer,
  LOAD_MS,
  LocalEngine,
  LocalStream,
  ModelStore,
  PIECE_BYTES,
  quietCut,
  rms,
  type ServerDeps,
  type ServerProcess,
  TICK_MS,
  type Transcribe,
  wav,
  WhisperServer,
} from "../src/main/whisper";

const SECOND = 32000; // bytes of 16 kHz 16-bit PCM

/** PCM loud enough to be speech: a square wave. */
function speech(bytes: number): Uint8Array {
  const view = new DataView(new ArrayBuffer(bytes));
  for (let i = 0; i < bytes / 2; i++) view.setInt16(i * 2, i % 40 < 20 ? 4000 : -4000, true);
  return new Uint8Array(view.buffer);
}

const silence = (bytes: number) => new Uint8Array(bytes);

function recorder() {
  const texts: string[] = [];
  const ended: (string | null)[] = [];
  const listener: Listener = { text: (text) => texts.push(text), ended: (error) => ended.push(error) };
  return { texts, ended, listener };
}

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "whisper-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("findServer", () => {
  it("looks on the PATH, then in Homebrew's folders", async () => {
    const tried: string[] = [];
    const found = (at: string) => async (path: string) => {
      tried.push(path);
      return path === at;
    };
    expect(await findServer({ PATH: "/usr/bin:/opt/tools" }, "darwin", found("/opt/tools/whisper-server"))).toBe(
      "/opt/tools/whisper-server",
    );
    tried.length = 0;
    expect(await findServer({ PATH: "/usr/bin" }, "darwin", found("/opt/homebrew/bin/whisper-server"))).toBe(
      "/opt/homebrew/bin/whisper-server",
    );
    expect(tried).toEqual(["/usr/bin/whisper-server", "/opt/homebrew/bin/whisper-server"]);
  });

  it("is null when whisper.cpp isn't installed", async () => {
    expect(await findServer({}, "linux", async () => false)).toBeNull();
  });

  it("finds a real executable, not a plain file", async () => {
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "whisper-server"), "#!/bin/sh\n", { mode: 0o644 });
    expect(await findServer({ PATH: bin }, "linux")).toBeNull();
    chmodSync(join(bin, "whisper-server"), 0o755);
    expect(await findServer({ PATH: bin }, "linux")).toBe(join(bin, "whisper-server"));
  });
});

describe("wav", () => {
  it("wraps 16 kHz 16-bit mono PCM in a WAV header", () => {
    const file = wav(speech(320));
    const view = new DataView(file.buffer);
    const text = (at: number) => String.fromCharCode(...file.subarray(at, at + 4));
    expect(file.byteLength).toBe(364);
    expect([text(0), text(8), text(12), text(36)]).toEqual(["RIFF", "WAVE", "fmt ", "data"]);
    expect(view.getUint32(4, true)).toBe(356);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(320);
  });
});

describe("cleanText", () => {
  it("drops what whisper writes for sounds that aren't words", () => {
    expect(cleanText(" [BLANK_AUDIO]")).toBe("");
    expect(cleanText(" Fix the login. (wind blowing) *laughs* ♪\n")).toBe("Fix the login.");
    expect(cleanText(" in   my-app [ Silence ] now ")).toBe("in my-app now");
  });
});

describe("rms and quietCut", () => {
  it("measures loudness, and cuts a long piece at its quietest moment near the end", () => {
    expect(rms(silence(320))).toBe(0);
    expect(rms(speech(320))).toBe(4000);
    expect(rms(new Uint8Array(0))).toBe(0);
    const piece = new Uint8Array(SECOND * 5);
    piece.set(speech(SECOND * 5));
    piece.set(silence(SECOND / 10), SECOND * 4); // a pause at 4 s
    expect(quietCut(piece)).toBe(SECOND * 4);
    // Too early to be looked at: the last three seconds only.
    piece.set(speech(SECOND * 5));
    piece.set(silence(SECOND / 10), SECOND);
    expect(quietCut(piece)).toBeGreaterThanOrEqual(SECOND * 2);
  });
});

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("ModelStore", () => {
  const bytes = speech(4096);
  const model = { file: "ggml-test.bin", url: "https://example.test/ggml-test.bin", bytes: 4096, sha256: sha256(bytes) };

  function served(body: Uint8Array | null, status = 200) {
    const urls: string[] = [];
    const fetch = async (url: string) => {
      urls.push(url);
      if (body === null) throw new Error("offline");
      return new Response(new Blob([new Uint8Array(body)]), { status });
    };
    return { fetch, urls };
  }

  it("downloads the model into the home once, telling how far it has come", async () => {
    const { fetch, urls } = served(bytes);
    const models = new ModelStore(home, fetch, model);
    expect(models.path).toBe(join(home, "desktop", "whisper", "ggml-test.bin"));
    expect(await models.has()).toBe(false);
    const progress: number[] = [];
    await Promise.all([
      models.download((received, total) => progress.push(received / total)),
      models.download(() => {}), // joins the first
    ]);
    expect(urls).toEqual([model.url]);
    expect(progress.at(-1)).toBe(1);
    expect(await models.has()).toBe(true);
    expect(readFileSync(models.path)).toEqual(Buffer.from(bytes));
    expect(existsSync(`${models.path}.part`)).toBe(false);
    await models.download(() => {}); // there already: nothing fetched
    expect(urls).toHaveLength(1);
  });

  it("keeps nothing that isn't the expected file", async () => {
    const wrong = speech(4096);
    wrong[0] ^= 1;
    const models = new ModelStore(home, served(wrong).fetch, model);
    await expect(models.download(() => {})).rejects.toThrow("isn't the expected file");
    expect(await models.has()).toBe(false);
    expect(existsSync(`${models.path}.part`)).toBe(false);
  });

  it("says so when it can't download", async () => {
    await expect(new ModelStore(home, served(null).fetch, model).download(() => {})).rejects.toThrow(
      "Couldn't download the speech model",
    );
    await expect(new ModelStore(home, served(bytes, 404).fetch, model).download(() => {})).rejects.toThrow(
      "Couldn't download the speech model",
    );
  });
});

/** A whisper-server that answers /health as told and transcribes as told. */
function fakeServer(options: { loading?: number; text?: string; status?: number } = {}) {
  // `clock: false` stops time, so a server that keeps loading never times out.
  const health = { loading: options.loading ?? 0, clock: true };
  const spawned: { command: string; args: string[]; process: ServerProcess & { exit(line: string): void; killed: boolean } }[] = [];
  const posted: { url: string; form: FormData }[] = [];
  let now = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const deps: ServerDeps = {
    spawn(command, args) {
      const exits: ((line: string) => void)[] = [];
      const process = {
        killed: false,
        kill() {
          process.killed = true;
        },
        onExit(callback: (line: string) => void) {
          exits.push(callback);
        },
        exit(line: string) {
          exits.forEach((callback) => callback(line));
        },
      };
      spawned.push({ command, args, process });
      return process;
    },
    async fetch(url, init) {
      if (url.endsWith("/health")) {
        if (health.loading > 0) {
          health.loading--;
          return new Response('{"status":"loading model"}', { status: 503 });
        }
        return new Response('{"status":"ok"}');
      }
      posted.push({ url, form: init?.body as FormData });
      const status = options.status ?? 200;
      const body = status === 200 ? { text: options.text ?? " Fix the login.\n" } : { error: "failed to process audio" };
      return new Response(JSON.stringify(body), { status });
    },
    freePort: async () => 40123,
    sleep: async (ms) => {
      if (health.clock) now += ms;
      await new Promise((resolve) => setImmediate(resolve)); // a test may act meanwhile
    },
  };
  return { deps, spawned, posted, health };
}

describe("WhisperServer", () => {
  it("starts whisper-server on 127.0.0.1 with the model and waits until it has loaded it", async () => {
    const { deps, spawned } = fakeServer({ loading: 3 });
    const server = new WhisperServer(deps, "/opt/homebrew/bin/whisper-server", "/home/m.bin");
    expect(await server.ready()).toBe("http://127.0.0.1:40123");
    expect(await server.ready()).toBe("http://127.0.0.1:40123");
    expect(spawned).toHaveLength(1);
    expect(spawned[0].command).toBe("/opt/homebrew/bin/whisper-server");
    expect(spawned[0].args).toEqual(["-m", "/home/m.bin", "--host", "127.0.0.1", "--port", "40123", "-nt"]);
  });

  it("posts the audio as WAV with the prompt, and gives whisper's text back", async () => {
    const { deps, posted } = fakeServer();
    const server = new WhisperServer(deps, "whisper-server", "m.bin");
    expect(await server.transcribe(speech(640), "my-app, fix-login")).toBe(" Fix the login.\n");
    expect(posted[0].url).toBe("http://127.0.0.1:40123/inference");
    const form = posted[0].form;
    expect((form.get("file") as Blob).size).toBe(44 + 640);
    expect(form.get("response_format")).toBe("json");
    expect(form.get("prompt")).toBe("my-app, fix-login");
    await server.transcribe(speech(640), "");
    expect(posted[1].form.has("prompt")).toBe(false);
  });

  it("says why it couldn't transcribe", async () => {
    const { deps } = fakeServer({ status: 500 });
    const server = new WhisperServer(deps, "whisper-server", "m.bin");
    await expect(server.transcribe(speech(640), "")).rejects.toThrow(
      "whisper.cpp couldn't transcribe the audio: failed to process audio.",
    );
  });

  it("says why when the server stops while loading, and starts it again next time", async () => {
    const { deps, spawned, health } = fakeServer({ loading: Infinity });
    health.clock = false;
    const server = new WhisperServer(deps, "whisper-server", "m.bin");
    const starting = server.ready();
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    spawned[0].process.exit("error: failed to initialize whisper context");
    await expect(starting).rejects.toThrow("whisper.cpp stopped: error: failed to initialize whisper context.");
    health.loading = 0;
    expect(await server.ready()).toBe("http://127.0.0.1:40123");
    expect(spawned).toHaveLength(2);
    spawned[1].process.exit(""); // it dies later: the next dictation starts it again
    await server.ready();
    expect(spawned).toHaveLength(3);
  });

  it("gives up on a model that doesn't load in time", async () => {
    const { deps, spawned } = fakeServer({ loading: Infinity });
    const server = new WhisperServer(deps, "whisper-server", "m.bin");
    await expect(server.ready()).rejects.toThrow("didn't load the speech model in time");
    expect(spawned[0].process.killed).toBe(true);
    expect(LOAD_MS).toBeGreaterThanOrEqual(60_000);
  });

  it("stops the server when the app quits, and starts none after", async () => {
    const { deps, spawned } = fakeServer();
    const server = new WhisperServer(deps, "whisper-server", "m.bin");
    await server.ready();
    server.stop();
    expect(spawned[0].process.killed).toBe(true);
    await expect(server.ready()).rejects.toThrow("quitting");
    expect(spawned).toHaveLength(1);
  });
});

describe("LocalEngine", () => {
  it("says what is missing: whisper.cpp, then the model", async () => {
    const { deps, spawned } = fakeServer();
    let program: string | null = null;
    const engine = new LocalEngine(home, deps, async () => program);
    expect(await engine.status()).toEqual({ server: null, model: false, modelBytes: 147964211 });
    await expect(engine.transcriber()).rejects.toThrow("brew install whisper-cpp");
    program = "/usr/local/bin/whisper-server";
    await expect(engine.transcriber()).rejects.toThrow("needs its speech model");
    expect(spawned).toEqual([]);
  });

  it("transcribes once whisper.cpp and the model are there, with one server for every dictation", async () => {
    const { deps, spawned } = fakeServer();
    const engine = new LocalEngine(home, deps, async () => "/usr/local/bin/whisper-server");
    mkdirSync(join(home, "desktop", "whisper"), { recursive: true });
    writeFileSync(engine.models.path, "");
    truncateSync(engine.models.path, 147964211); // sparse: the size is what is checked
    expect((await engine.status()).model).toBe(true);
    const transcribe = await engine.transcriber();
    expect(await transcribe(speech(640), "")).toBe(" Fix the login.\n");
    await engine.transcriber();
    expect(spawned).toHaveLength(1);
    expect(spawned[0].args.slice(0, 2)).toEqual(["-m", engine.models.path]);
    engine.stop();
    expect(spawned[0].process.killed).toBe(true);
  });
});

describe("LocalStream", () => {
  /** A transcriber that answers as told, by default at once, and records what it was given. */
  function transcriber(answers: (string | Error)[] = []) {
    const calls: { bytes: number; prompt: string }[] = [];
    const waiting: (() => void)[] = [];
    let hold = false;
    const transcribe: Transcribe = async (pcm, prompt) => {
      calls.push({ bytes: pcm.byteLength, prompt });
      if (hold) await new Promise<void>((resolve) => waiting.push(resolve));
      const answer = answers.shift() ?? `piece ${calls.length}`;
      if (answer instanceof Error) throw answer;
      return answer;
    };
    return {
      transcribe,
      calls,
      hold: () => (hold = true),
      release: () => {
        hold = false;
        waiting.splice(0).forEach((resolve) => resolve());
      },
    };
  }

  function stream(answers?: (string | Error)[], hints = ["my-app", "fix-login"]) {
    vi.useFakeTimers();
    const fake = transcriber(answers);
    const said = recorder();
    const local = new LocalStream(fake.transcribe, hints, said.listener);
    const send = (pcm: Uint8Array) => local.audio(pcm.slice().buffer);
    const tick = () => vi.advanceTimersByTimeAsync(TICK_MS);
    return { local, send, tick, ...fake, ...said };
  }

  it("guesses at what is being said as it grows, each half second of new speech", async () => {
    const { send, tick, calls, texts } = stream(["Fix", "Fix the login"]);
    send(speech(SECOND / 8));
    await tick(); // too little to guess at
    expect(calls).toEqual([]);
    send(speech(SECOND));
    await tick();
    send(speech(SECOND / 4));
    await tick(); // not enough new speech
    send(speech(SECOND / 4));
    await tick();
    expect(calls.map((call) => call.bytes)).toEqual([SECOND * 1.125, SECOND * 1.625]);
    expect(texts).toEqual(["Fix", "Fix the login"]);
  });

  it("gives whisper the hints, then what was said before, as its prompt", async () => {
    const { local, send, tick, calls, ended } = stream([" Fix the login.", "In my-app."]);
    send(speech(PIECE_BYTES)); // a whole piece: final
    await tick();
    send(speech(SECOND));
    local.stop();
    await vi.waitFor(() => expect(ended).toEqual([null]));
    expect(calls.map((call) => call.prompt)).toEqual([
      "my-app, fix-login",
      "my-app, fix-login. Fix the login.",
    ]);
  });

  it("on stop, transcribes the rest, takes no more audio, then ends", async () => {
    const { local, send, calls, texts, ended } = stream(["Fix the login."]);
    send(speech(SECOND));
    local.stop();
    send(speech(SECOND));
    await vi.waitFor(() => expect(ended).toEqual([null]));
    expect(calls.map((call) => call.bytes)).toEqual([SECOND]);
    expect(texts).toEqual(["Fix the login."]);
  });

  it("stopped while a guess is under way, drops the guess and transcribes the rest", async () => {
    const { local, send, tick, calls, texts, ended, hold, release } = stream(["Fix", "Fix the login."]);
    hold();
    send(speech(SECOND));
    await tick();
    send(speech(SECOND / 2));
    local.stop();
    release();
    await vi.waitFor(() => expect(ended).toEqual([null]));
    expect(calls.map((call) => call.bytes)).toEqual([SECOND, SECOND * 1.5]);
    expect(texts).toEqual(["Fix the login."]);
  });

  it("cuts long speech at a pause into final pieces, in order", async () => {
    const { local, send, tick, calls, texts, ended } = stream(["One.", "Two."]);
    const first = speech(PIECE_BYTES);
    first.set(silence(SECOND / 10), PIECE_BYTES - SECOND); // a pause a second before the end
    send(first);
    await tick();
    expect(calls.map((call) => call.bytes)).toEqual([PIECE_BYTES - SECOND]);
    expect(texts).toEqual(["One."]);
    local.stop();
    await vi.waitFor(() => expect(ended).toEqual([null]));
    expect(calls[1].bytes).toBe(SECOND);
    expect(texts).toEqual(["One.", "One. Two."]);
  });

  it("drops a guess whose audio was cut into a final piece while it was made", async () => {
    const { local, send, tick, calls, texts, hold, release } = stream(["Fix the", "Fix the login."]);
    hold();
    send(speech(SECOND));
    await tick(); // a guess at the first second, under way
    send(speech(PIECE_BYTES)); // past a piece: cut, with that second in the final piece
    release();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    await vi.waitFor(() => expect(texts).toEqual(["Fix the login."]));
    local.cancel();
  });

  it("sends whisper no silence, which it would make words up for", async () => {
    const { local, send, tick, calls, texts, ended } = stream();
    send(silence(SECOND * 2));
    await tick();
    local.stop();
    await vi.waitFor(() => expect(ended).toEqual([null]));
    expect(calls).toEqual([]);
    expect(texts).toEqual([]);
  });

  it("drops what whisper writes for sounds that aren't words", async () => {
    const { local, send, texts, ended } = stream([" [BLANK_AUDIO]"]);
    send(speech(SECOND));
    local.stop();
    await vi.waitFor(() => expect(ended).toEqual([null]));
    expect(texts).toEqual([]);
  });

  it("says why when whisper.cpp fails, and transcribes no more", async () => {
    const { send, tick, calls, ended } = stream([new Error("whisper.cpp stopped answering.")]);
    send(speech(SECOND));
    await tick();
    expect(ended).toEqual(["whisper.cpp stopped answering."]);
    send(speech(SECOND));
    await tick();
    expect(calls).toHaveLength(1);
  });

  it("cancelled, transcribes nothing more and tells no one", async () => {
    const { local, send, tick, calls, texts, ended, hold, release } = stream();
    hold();
    send(speech(SECOND));
    await tick();
    local.cancel();
    release();
    await tick();
    expect(calls).toHaveLength(1);
    expect(texts).toEqual([]);
    expect(ended).toEqual([]);
  });
});
