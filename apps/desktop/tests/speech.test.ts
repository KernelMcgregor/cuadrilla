import { describe, expect, it, vi } from "vitest";

import { DictationError, type Listener } from "../src/main/dictation";
import { type Helper, helperPath, MacStream, Utterances } from "../src/main/speech";
// @ts-expect-error: a plain .mjs script, without types
import { swiftArgs } from "../scripts/build-speech.mjs";

/** The helper's process: what it was given, and what a test makes it say. */
function fakeHelper() {
  let line: (text: string) => void = () => {};
  let exit: () => void = () => {};
  const helper = {
    audio: [] as number[],
    ended: false,
    killed: false,
    write: (pcm: Uint8Array) => void helper.audio.push(pcm.byteLength),
    end: () => void (helper.ended = true),
    kill: () => void (helper.killed = true),
    onLine: (callback: typeof line) => void (line = callback),
    onExit: (callback: typeof exit) => void (exit = callback),
    say: (message: object) => line(JSON.stringify(message)),
    raw: (text: string) => line(text),
    exit: () => exit(),
  };
  return helper satisfies Helper & Record<string, unknown>;
}

function start() {
  const helper = fakeHelper();
  const texts: string[] = [];
  const ended: (string | null)[] = [];
  const listener: Listener = { text: (text) => texts.push(text), ended: (error) => ended.push(error) };
  const stream = new MacStream(helper, listener);
  return { helper, stream, texts, ended };
}

const text = (said: string, ended = false) => ({ type: "text", text: said, ended });

describe("Utterances", () => {
  it("replaces the utterance being said, and keeps it once another starts from nothing", () => {
    const said = new Utterances();
    said.hear("Fix the", false);
    said.hear("Fix the login.", true);
    expect(said.text).toBe("Fix the login.");
    said.hear("Then", false);
    said.hear("Then test it.", true);
    expect(said.text).toBe("Fix the login. Then test it.");
  });

  it("says nothing twice when the Mac goes on with an utterance it had ended", () => {
    const said = new Utterances();
    said.hear("Fix the login", true);
    said.hear("Fix the login, then test it", false);
    expect(said.text).toBe("Fix the login, then test it");
  });

  it("keeps the words when a last result is empty, or a new recognition starts", () => {
    const said = new Utterances();
    said.hear("Fix the login.", true);
    said.hear("", true);
    said.hear("Fix the log", false);
    said.next();
    said.hear("Fix the login.", false);
    expect(said.text).toBe("Fix the login. Fix the log Fix the login.");
  });
});

describe("MacStream", () => {
  it("is ready once the helper listens, sends it the audio and passes the words on", async () => {
    const { helper, stream, texts, ended } = start();
    const ready = vi.fn();
    void stream.ready.then(ready);
    await Promise.resolve();
    expect(ready).not.toHaveBeenCalled();
    helper.say({ type: "ready" });
    await stream.ready;

    stream.audio(new ArrayBuffer(3200));
    expect(helper.audio).toEqual([3200]);
    helper.say(text("Fix"));
    helper.say(text("Fix")); // the same: not passed on again
    helper.raw("not json");
    helper.say(text("Fix the login.", true));
    expect(texts).toEqual(["Fix", "Fix the login."]);

    stream.stop();
    stream.audio(new ArrayBuffer(3200));
    expect(helper.ended).toBe(true);
    expect(helper.audio).toEqual([3200]);
    helper.say(text("Fix the login page."));
    helper.say({ type: "done" });
    helper.exit();
    expect(texts.at(-1)).toBe("Fix the login page."); // the same utterance, gone on with
    expect(ended).toEqual([null]);
  });

  it("says where to allow speech recognition when it was refused", async () => {
    const { helper, stream, ended } = start();
    helper.say({ type: "failed", why: "denied", message: "" });
    helper.exit();
    const failure = await stream.ready.catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DictationError);
    expect((failure as DictationError).fix).toBe("speech");
    expect(ended).toEqual([]); // the start failed: there was no dictation to end
  });

  it("says what to turn on when the Mac can't recognize the language by itself", async () => {
    const { helper, stream } = start();
    helper.say({ type: "failed", why: "language", message: "" });
    await expect(stream.ready).rejects.toMatchObject({ fix: "keyboard" });
  });

  it("fails when the helper stops: before it listens, and while it does", async () => {
    const early = start();
    early.helper.exit();
    await expect(early.stream.ready).rejects.toThrow("speech recognition stopped");

    const late = start();
    late.helper.say({ type: "ready" });
    late.helper.say({ type: "failed", why: "error", message: "The recognizer broke." });
    late.helper.exit();
    expect(late.ended).toEqual(["The Mac's speech recognition stopped: The recognizer broke."]);
  });

  it("ends by itself when the last words don't come", () => {
    vi.useFakeTimers();
    const { helper, stream, ended } = start();
    helper.say({ type: "ready" });
    stream.stop();
    vi.advanceTimersByTime(3000);
    expect(helper.killed).toBe(true);
    expect(ended).toEqual([null]);
    vi.useRealTimers();
  });

  it("cancelled, ends the helper and tells no one", async () => {
    const { helper, stream, ended } = start();
    stream.cancel();
    helper.exit();
    expect(helper.killed).toBe(true);
    await expect(stream.ready).rejects.toThrow("cancelled");
    expect(ended).toEqual([]);
  });
});

it("finds the helper in the packaged app and in a checkout, on a Mac only", () => {
  const packaged = { packaged: true, resources: "/App/Resources", app: "/repo/apps/desktop" };
  expect(helperPath("darwin", packaged)).toBe("/App/Resources/bin/cuadrilla-speech");
  expect(helperPath("darwin", { ...packaged, packaged: false })).toBe(
    "/repo/apps/desktop/build/speech/cuadrilla-speech",
  );
  expect(helperPath("linux", packaged)).toBeNull();
});

it("builds the helper for the Mac's architecture, with its reason to listen inside", () => {
  const args = swiftArgs("x64", "/src", "/out/cuadrilla-speech");
  expect(args).toContain("x86_64-apple-macos12.0");
  expect(args).toContain("/src/Info.plist");
  expect(() => swiftArgs("mips", "/src", "/out")).toThrow("mips");
});
