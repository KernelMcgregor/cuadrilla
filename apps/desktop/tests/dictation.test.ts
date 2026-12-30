import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DictationManager,
  DictationStream,
  DRAIN_MS,
  type DictationDeps,
  type Engine,
  EngineStore,
  hintsFrom,
  KeyStore,
  listenUrl,
  parseHeard,
  systemPane,
  Transcript,
  type Listener,
  type Secrets,
  type Socket,
} from "../src/main/dictation";
import type { Transcribe } from "../src/main/whisper";

/** A keychain that "encrypts" by reversing and tagging, so a test can see the file isn't plain. */
function fakeSecrets(available = true): Secrets {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (text) => Buffer.from(`enc:${[...text].reverse().join("")}`),
    decryptString: (encrypted) => {
      const text = encrypted.toString();
      if (!text.startsWith("enc:")) throw new Error("not ours");
      return [...text.slice(4)].reverse().join("");
    },
  };
}

class FakeSocket implements Socket {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  sent: (string | ArrayBuffer)[] = [];
  closed = false;

  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {}

  send(data: string | ArrayBuffer) {
    if (this.readyState !== 1) throw new Error("not open");
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  hear(text: string, final: boolean) {
    const result = { type: "Results", is_final: final, channel: { alternatives: [{ transcript: text }] } };
    this.onmessage?.({ data: JSON.stringify(result) });
  }
  end(code = 1000, reason = "") {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

function recorder() {
  const texts: string[] = [];
  const ended: (string | null)[] = [];
  const listener: Listener = { text: (text) => texts.push(text), ended: (error) => ended.push(error) };
  return { texts, ended, listener };
}

const chunk = (bytes: number) => new Uint8Array(bytes).buffer;

/** PCM loud enough to be speech: a square wave. */
function speech(bytes: number): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(bytes));
  for (let i = 0; i < bytes / 2; i++) view.setInt16(i * 2, i % 40 < 20 ? 4000 : -4000, true);
  return view.buffer;
}

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "dictation-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  vi.useRealTimers();
});

describe("KeyStore", () => {
  it("keeps the key encrypted under the home's desktop folder, readable only by the user", async () => {
    const keys = new KeyStore(home, fakeSecrets());
    expect(await keys.has()).toBe(false);
    await keys.save("  dg-secret-123 ");
    expect(await keys.read()).toBe("dg-secret-123");
    expect(await new KeyStore(home, fakeSecrets()).has()).toBe(true);
    const file = join(home, "desktop", "dictation-key.bin");
    expect(readFileSync(file, "utf8")).not.toContain("dg-secret-123");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("forgets the key", async () => {
    const keys = new KeyStore(home, fakeSecrets());
    await keys.save("dg-secret-123");
    await keys.clear();
    expect(await keys.read()).toBeNull();
    await keys.clear(); // nothing to forget: fine
  });

  it("refuses to keep a key it can't encrypt", async () => {
    const keys = new KeyStore(home, fakeSecrets(false));
    await expect(keys.save("dg-secret-123")).rejects.toThrow("no keychain");
    expect(await keys.has()).toBe(false);
  });

  it("refuses what isn't a key", async () => {
    const keys = new KeyStore(home, fakeSecrets());
    for (const bad of ["", "   ", "two words", "x".repeat(600), 42, null]) {
      await expect(keys.save(bad)).rejects.toThrow("doesn't look like");
    }
  });

  it("reads a key it can't decrypt as no key", async () => {
    mkdirSync(join(home, "desktop"), { recursive: true });
    writeFileSync(join(home, "desktop", "dictation-key.bin"), "from another machine");
    expect(await new KeyStore(home, fakeSecrets()).read()).toBeNull();
  });

  it("keeps another service's key in a file of its own", async () => {
    const linear = new KeyStore(home, fakeSecrets(), { service: "Linear", file: "linear-key.bin" });
    await expect(linear.save("two words")).rejects.toThrow("doesn't look like a Linear API key");
    await linear.save("lin_api_placeholder");
    expect(await new KeyStore(home, fakeSecrets()).has()).toBe(false);
    expect(statSync(join(home, "desktop", "linear-key.bin")).mode & 0o777).toBe(0o600);
  });
});

describe("EngineStore", () => {
  it("is the Mac's own until another engine is chosen, and keeps the choice in the home", async () => {
    const engines = new EngineStore(home);
    expect(await engines.read()).toBe("mac");
    await engines.save("local");
    expect(await new EngineStore(home).read()).toBe("local");
    expect(JSON.parse(readFileSync(join(home, "desktop", "dictation.json"), "utf8"))).toEqual({
      engine: "local",
    });
    await engines.save("deepgram");
    expect(await engines.read()).toBe("deepgram");
  });

  it("refuses an engine it doesn't know, and reads a broken file as the default", async () => {
    const engines = new EngineStore(home);
    await expect(engines.save("cloud")).rejects.toThrow("No engine cloud");
    mkdirSync(join(home, "desktop"), { recursive: true });
    writeFileSync(join(home, "desktop", "dictation.json"), "{not json");
    expect(await engines.read()).toBe("mac");
  });
});

describe("systemPane", () => {
  it("opens the pane of a permission, and nothing else a page asks for", () => {
    expect(systemPane("microphone")).toMatch(/^x-apple.systempreferences:.*Privacy_Microphone$/);
    expect(systemPane("speech")).toMatch(/Privacy_SpeechRecognition$/);
    for (const bad of ["settings", "toString", "https://example.com", null]) {
      expect(systemPane(bad)).toBeNull();
    }
  });
});

describe("hintsFrom", () => {
  it("takes project and agent names, then the names of owned files", () => {
    const state = {
      projects: [
        {
          name: "my-app",
          agents: [
            { name: "fix-login", owned_paths: ["src/login.ts", "src/auth/"] },
            { name: "fix-login", owned_paths: null },
            { name: "x" },
          ],
        },
        { name: "billing", agents: [] },
      ],
    };
    expect(hintsFrom(state)).toEqual(["my-app", "fix-login", "billing", "login", "auth"]);
  });

  it("gives nothing for no state, and keeps under Deepgram's limit", () => {
    expect(hintsFrom(null)).toEqual([]);
    expect(hintsFrom({ projects: "nope" })).toEqual([]);
    const many = { projects: Array.from({ length: 80 }, (_, i) => ({ name: `project-${i}` })) };
    expect(hintsFrom(many)).toHaveLength(50);
  });
});

describe("listenUrl", () => {
  it("asks for 16 kHz mono PCM with interim results, and repeats keyterm for each hint", () => {
    const url = new URL(listenUrl(["my-app", "fix login"]));
    expect(url.origin + url.pathname).toBe("wss://api.deepgram.com/v1/listen");
    expect(url.searchParams.get("encoding")).toBe("linear16");
    expect(url.searchParams.get("sample_rate")).toBe("16000");
    expect(url.searchParams.get("channels")).toBe("1");
    expect(url.searchParams.get("interim_results")).toBe("true");
    expect(url.searchParams.getAll("keyterm")).toEqual(["my-app", "fix login"]);
  });
});

describe("parseHeard and Transcript", () => {
  it("reads Deepgram's results and ignores everything else", () => {
    const result = (transcript: unknown, final: boolean) =>
      JSON.stringify({ type: "Results", is_final: final, channel: { alternatives: [{ transcript }] } });
    expect(parseHeard(result(" fix the login ", false))).toEqual({ text: "fix the login", final: false });
    expect(parseHeard(result("done", true))).toEqual({ text: "done", final: true });
    expect(parseHeard(JSON.stringify({ type: "Metadata" }))).toBeNull();
    expect(parseHeard(result(7, true))).toBeNull();
    expect(parseHeard("not json")).toBeNull();
    expect(parseHeard(new ArrayBuffer(2))).toBeNull();
  });

  it("keeps the final pieces and replaces the guess still being said", () => {
    const transcript = new Transcript();
    transcript.add({ text: "fix", final: false });
    expect(transcript.text).toBe("fix");
    transcript.add({ text: "fix the login", final: true });
    transcript.add({ text: "in my", final: false });
    expect(transcript.text).toBe("fix the login in my");
    transcript.add({ text: "in my-app", final: true });
    transcript.add({ text: "", final: true });
    expect(transcript.text).toBe("fix the login in my-app");
  });
});

describe("DictationStream", () => {
  function stream() {
    let socket: FakeSocket | null = null;
    const heard = recorder();
    const dictation = new DictationStream(
      (url, protocols) => (socket = new FakeSocket(url, protocols)),
      "dg-secret-123",
      ["my-app"],
      heard.listener,
    );
    return { dictation, socket: socket as unknown as FakeSocket, ...heard };
  }

  it("authenticates with the key as a subprotocol, not in the URL", () => {
    const { socket } = stream();
    expect(socket.protocols).toEqual(["token", "dg-secret-123"]);
    expect(socket.url).not.toContain("dg-secret-123");
    expect(new URL(socket.url).searchParams.getAll("keyterm")).toEqual(["my-app"]);
  });

  it("is ready once the socket opens, then streams the audio", async () => {
    const { dictation, socket } = stream();
    socket.open();
    await dictation.ready;
    dictation.audio(chunk(0)); // nothing to send
    dictation.audio(chunk(640));
    expect(socket.sent.map((data) => (data as ArrayBuffer).byteLength)).toEqual([640]);
  });

  it("passes the transcript on as it changes", () => {
    const { socket, texts } = stream();
    socket.open();
    socket.hear("fix", false);
    socket.hear("fix", false); // the same: not passed on again
    socket.hear("fix the login", true);
    socket.onmessage?.({ data: JSON.stringify({ type: "Metadata" }) });
    expect(texts).toEqual(["fix", "fix the login"]);
  });

  it("on stop, asks for the last words, takes no more audio, and ends when Deepgram closes", () => {
    const { dictation, socket, texts, ended } = stream();
    socket.open();
    dictation.stop();
    dictation.audio(chunk(320));
    expect(socket.sent).toEqual([JSON.stringify({ type: "CloseStream" })]);
    socket.hear("and test it", true);
    socket.end(1000);
    expect(texts).toEqual(["and test it"]);
    expect(ended).toEqual([null]);
  });

  it("closes the socket itself when the last words don't come", () => {
    vi.useFakeTimers();
    const { dictation, socket, ended } = stream();
    socket.open();
    dictation.stop();
    vi.advanceTimersByTime(DRAIN_MS);
    expect(socket.closed).toBe(true);
    expect(ended).toEqual([null]);
    socket.end(1000); // the close that follows ends nothing twice
    expect(ended).toEqual([null]);
  });

  it("says why when the socket never opens: no network, or a refused key", async () => {
    const { dictation, socket, ended } = stream();
    socket.end(1006);
    await expect(dictation.ready).rejects.toThrow(
      "Couldn't reach Deepgram, or it refused the API key.",
    );
    expect(ended).toEqual([]);
  });

  it("says why when Deepgram ends the stream", () => {
    const { socket, ended } = stream();
    socket.open();
    socket.end(1011, "NET-0000");
    expect(ended).toEqual(["Deepgram ended the dictation (1011: NET-0000)."]);
  });

  it("cancelled, closes the socket and tells no one", () => {
    const { dictation, socket, ended } = stream();
    socket.open();
    dictation.cancel();
    socket.end(1000);
    expect(socket.closed).toBe(true);
    expect(ended).toEqual([]);
  });
});

describe("DictationManager", () => {
  function manager(
    key: string | null = "dg-secret-123",
    microphone = true,
    engine: Engine = "deepgram",
    local: () => Promise<Transcribe> = async () => {
      throw new Error("not this engine");
    },
    mac: DictationDeps["mac"] = null,
    opens = true,
  ) {
    const sockets: FakeSocket[] = [];
    const dictations = new DictationManager({
      engine: async () => engine,
      keys: { read: async () => key },
      open: (url, protocols) => {
        const socket = new FakeSocket(url, protocols);
        sockets.push(socket);
        if (opens) queueMicrotask(() => socket.open());
        return socket;
      },
      hints: () => ["my-app"],
      microphone: async () => microphone,
      local,
      mac,
    });
    return { dictations, sockets };
  }

  it("dictates on this machine with no key and no socket", async () => {
    const heard: { pcm: number; prompt: string }[] = [];
    const transcribe: Transcribe = async (pcm, prompt) => {
      heard.push({ pcm: pcm.byteLength, prompt });
      return " Fix the login. ";
    };
    const { dictations, sockets } = manager(null, true, "local", async () => transcribe);
    const said = recorder();
    const id = await dictations.start(1, () => said.listener);
    dictations.audio(1, id, speech(32000));
    dictations.stop(1, id);
    await vi.waitFor(() => expect(said.ended).toEqual([null]));
    expect(said.texts).toEqual(["Fix the login."]);
    expect(heard).toEqual([{ pcm: 32000, prompt: "my-app" }]);
    expect(sockets).toEqual([]);
  });

  it("says what dictation on this machine is missing", async () => {
    const missing = async (): Promise<Transcribe> => {
      throw new Error("Dictation on this machine needs whisper.cpp.");
    };
    await expect(
      manager(null, true, "local", missing).dictations.start(1, () => recorder().listener),
    ).rejects.toThrow("needs whisper.cpp");
  });

  it("won't start without a key or the microphone", async () => {
    await expect(manager(null).dictations.start(1, () => recorder().listener)).rejects.toThrow(
      "Deepgram needs an API key",
    );
    await expect(
      manager("dg-secret-123", false).dictations.start(1, () => recorder().listener),
    ).rejects.toMatchObject({ fix: "microphone" });
  });

  it("uses the Mac's own recognition when it is the engine, and only then", async () => {
    const heard: string[][] = [];
    const listeners: Listener[] = [];
    const mac: DictationDeps["mac"] = (hints, listener) => {
      heard.push(hints);
      listeners.push(listener);
      return { ready: Promise.resolve(), audio() {}, stop: () => listener.ended(null), cancel() {} };
    };
    const never = async (): Promise<Transcribe> => {
      throw new Error("not this engine");
    };
    const own = manager("dg-secret-123", true, "mac", never, mac);
    const said = recorder();
    const id = await own.dictations.start(1, () => said.listener);
    listeners[0].text("Fix the login.");
    own.dictations.stop(1, id);
    expect(heard).toEqual([["my-app"]]);
    expect(said.texts).toEqual(["Fix the login."]);
    expect(said.ended).toEqual([null]);
    expect(own.sockets).toEqual([]); // a key is kept, but nothing goes to Deepgram

    const chosen = manager("dg-secret-123", true, "deepgram", never, mac);
    await chosen.dictations.start(1, () => recorder().listener);
    expect(chosen.sockets).toHaveLength(1);
    expect(heard).toHaveLength(1);
  });

  it("says so where there is no Mac to recognize speech", async () => {
    await expect(
      manager(null, true, "mac").dictations.start(1, () => recorder().listener),
    ).rejects.toMatchObject({ fix: "settings", message: expect.stringContaining("of its own") });
  });

  it("starts only once the engine hears; cancelled before, it closes it", async () => {
    const { dictations, sockets } = manager("dg-secret-123", true, "deepgram", undefined, null, false);
    const started = vi.fn();
    const starting = dictations.start(1, () => recorder().listener);
    starting.then(started, () => {});
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    expect(started).not.toHaveBeenCalled();
    dictations.cancel(1);
    await expect(starting).rejects.toThrow("cancelled");
    expect(sockets[0].closed).toBe(true);
  });

  it("takes audio and stops only for the window and id that started it", async () => {
    const { dictations, sockets } = manager();
    const heard = recorder();
    const id = await dictations.start(1, () => heard.listener);
    dictations.audio(2, id, chunk(320)); // another window
    dictations.audio(1, "other-id", chunk(320));
    dictations.audio(1, id, "not audio");
    dictations.audio(1, id, chunk(320));
    dictations.audio(1, id, Buffer.alloc(160)); // a view, as IPC may give it
    expect(sockets[0].sent.map((data) => (data as ArrayBuffer).byteLength)).toEqual([320, 160]);
    dictations.stop(2, id);
    expect(sockets[0].sent).toHaveLength(2);
    dictations.stop(1, id);
    expect(sockets[0].sent[2]).toBe(JSON.stringify({ type: "CloseStream" }));
  });

  it("a window's new dictation ends the last one, silently", async () => {
    const { dictations, sockets } = manager();
    const first = recorder();
    const second = recorder();
    await dictations.start(1, () => first.listener);
    const id = await dictations.start(1, () => second.listener);
    expect(sockets[0].closed).toBe(true);
    sockets[0].end(1000);
    expect(first.ended).toEqual([]);
    sockets[1].hear("hello", true);
    sockets[1].end(1000);
    expect(second.texts).toEqual(["hello"]);
    expect(second.ended).toEqual([null]);
    dictations.audio(1, id, chunk(320)); // ended: nothing to send to
    expect(sockets[1].sent).toEqual([]);
  });

  it("lets a stopped dictation say its last words while the next one runs", async () => {
    const { dictations, sockets } = manager();
    const first = recorder();
    dictations.stop(1, await dictations.start(1, () => first.listener));
    await dictations.start(1, () => recorder().listener);
    expect(sockets[0].closed).toBe(false);
    sockets[0].hear("and test it", true);
    sockets[0].end(1000);
    expect(first.texts).toEqual(["and test it"]);
    expect(first.ended).toEqual([null]);
  });

  it("opens one stream for overlapping starts: the later one", async () => {
    const { dictations, sockets } = manager();
    const first = dictations.start(1, () => recorder().listener);
    const second = dictations.start(1, () => recorder().listener);
    await expect(first).rejects.toThrow("cancelled");
    const id = await second;
    expect(sockets).toHaveLength(1);
    dictations.audio(1, id, chunk(320));
    expect(sockets[0].sent).toHaveLength(1);
  });

  it("opens no stream for a window cancelled while its dictation starts", async () => {
    const { dictations, sockets } = manager();
    const starting = dictations.start(1, () => recorder().listener);
    dictations.cancel(1);
    await expect(starting).rejects.toThrow("cancelled");
    expect(sockets).toEqual([]);
  });

  it("ends a closed window's dictation", async () => {
    const { dictations, sockets } = manager();
    const heard = recorder();
    await dictations.start(1, () => heard.listener);
    dictations.cancel(1);
    expect(sockets[0].closed).toBe(true);
    expect(heard.ended).toEqual([]);
  });
});
