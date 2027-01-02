// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Dictation, HOLD_MS } from "../src/renderer/dictation/Dictation";
import { useDictated } from "../src/renderer/dictation/useDictated";
import { OpenSettingsContext } from "../src/renderer/layout/reveal";
import { fakeDictation, type FakeDictation } from "./fixtures/dictation";

// The microphone: what the button started, and the PCM a test makes it send.
const microphone = vi.hoisted(() => ({
  send: null as ((pcm: ArrayBuffer) => void) | null,
  level: null as ((level: number) => void) | null,
  stops: 0,
  fail: null as Error | null,
}));
vi.mock("../src/renderer/dictation/capture", () => ({
  startCapture: async (send: (pcm: ArrayBuffer) => void, level: (level: number) => void) => {
    if (microphone.fail !== null) throw microphone.fail;
    microphone.send = send;
    microphone.level = level;
    return { stop: () => microphone.stops++ };
  },
}));

let dictation: FakeDictation;
let now: number;
const openSettings = vi.fn();

beforeEach(() => {
  dictation = fakeDictation();
  window.openfleet = { dictation: dictation.api } as unknown as typeof window.openfleet;
  microphone.send = null;
  microphone.stops = 0;
  microphone.fail = null;
  now = 1000;
  openSettings.mockReset();
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  vi.spyOn(Date, "now").mockImplementation(() => now);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Box({ initial = "", label = "Box" }: { initial?: string; label?: string }) {
  const [text, setText] = useState(initial);
  const dictated = useDictated();
  return (
    <OpenSettingsContext.Provider value={openSettings}>
      <textarea
        aria-label={label}
        ref={dictated.box}
        value={text}
        readOnly={dictated.writing}
        onChange={(event) => setText(event.target.value)}
      />
      <Dictation value={text} onChange={setText} {...dictated.mic} />
      <button type="button" disabled={dictated.dictating}>
        Send
      </button>
    </OpenSettingsContext.Provider>
  );
}

function show(initial?: string) {
  render(<Box initial={initial} />);
  return screen.getByRole("textbox", { name: "Box" }) as HTMLTextAreaElement;
}

const mic = (name: string) => screen.getByRole("button", { name });

/** A dictation that listens. */
async function listen() {
  await tap("Dictate");
  await waitFor(() => expect(mic("Stop dictating")).toBeTruthy());
}

const sendable = () => !(mic("Send") as HTMLButtonElement).disabled;

/** A tap: pressed and released at once. */
async function tap(name: string) {
  const button = mic(name);
  await act(async () => {
    fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(button, { button: 0, pointerId: 1 });
  });
}

describe("Dictation", () => {
  it("a tap starts it, the words follow what is said after the text, a second tap stops it", async () => {
    const box = show("Please");
    await tap("Dictate");
    await waitFor(() => expect(mic("Stop dictating").getAttribute("aria-pressed")).toBe("true"));
    expect(dictation.started).toEqual(["d-1"]);
    expect(box.readOnly).toBe(true);

    act(() => dictation.hear("fix the"));
    expect(box.value).toBe("Please fix the");
    act(() => dictation.hear("fix the login"));
    expect(box.value).toBe("Please fix the login");

    await tap("Stop dictating");
    expect(dictation.stopped).toEqual(["d-1"]);
    expect(microphone.stops).toBe(1);
    expect((mic("Finishing dictation") as HTMLButtonElement).disabled).toBe(true);
    act(() => dictation.hear("fix the login page"));
    act(() => dictation.end());
    expect(box.value).toBe("Please fix the login page");
    expect(box.readOnly).toBe(false);
    expect(mic("Dictate")).toBeTruthy();
  });

  it("held down, it talks until released", async () => {
    show();
    const button = mic("Dictate");
    await act(async () => {
      fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
    });
    await waitFor(() => expect(mic("Stop dictating")).toBeTruthy());
    now += HOLD_MS + 200;
    fireEvent.pointerUp(mic("Stop dictating"), { button: 0, pointerId: 1 });
    expect(dictation.stopped).toEqual(["d-1"]);
  });

  it("says it is connecting until the engine hears, then that it listens", async () => {
    const box = show();
    let open!: () => void;
    const start = dictation.api.start;
    dictation.api.start = () => new Promise((resolve) => (open = () => resolve(start())));
    await tap("Dictate");
    expect(screen.getByRole("status").textContent).toBe("Connecting…");
    expect(document.querySelector(".waveform")).toBeNull();
    expect(microphone.send).toBeNull();
    await act(async () => open());
    expect(screen.getByRole("status").textContent).toBe("Listening");
    expect(box.readOnly).toBe(true);

    await tap("Stop dictating");
    expect(screen.queryByRole("status")).toBeNull();
    expect(document.querySelector(".waveform")).toBeNull();
  });

  it("given up while it connects, it is over at once, and starts again", async () => {
    show();
    const opens: (() => void)[] = [];
    const start = dictation.api.start;
    dictation.api.start = () => new Promise((resolve) => opens.push(() => resolve(start())));
    await tap("Dictate");
    await tap("Cancel dictation");
    expect(mic("Dictate")).toBeTruthy();
    expect(dictation.cancelled).toBe(1);

    await tap("Dictate");
    await act(async () => opens[0]()); // the first one's answer, late
    expect(mic("Cancel dictation")).toBeTruthy();
    expect(microphone.send).toBeNull();
    await act(async () => opens[1]());
    expect(mic("Stop dictating")).toBeTruthy();
  });

  it("held and let go while it connects, it ends once the engine is ready, without the microphone", async () => {
    show();
    let open!: () => void;
    const start = dictation.api.start;
    dictation.api.start = () => new Promise((resolve) => (open = () => resolve(start())));
    fireEvent.pointerDown(mic("Dictate"), { button: 0, pointerId: 1 });
    now += HOLD_MS;
    fireEvent.pointerUp(mic("Cancel dictation"), { button: 0, pointerId: 1 });
    expect(dictation.cancelled).toBe(0); // macOS may be asking for its permission
    await act(async () => open());
    expect(dictation.cancelled).toBe(1);
    expect(microphone.send).toBeNull();
    expect(mic("Dictate")).toBeTruthy();
  });

  it("draws the voice from the capture's levels, the newest on the right", async () => {
    show();
    await listen();
    act(() => {
      microphone.level!(0.25);
      microphone.level!(1);
    });
    const bars = [...document.querySelectorAll<HTMLElement>(".waveform > span")];
    expect(bars.slice(-3).map((bar) => bar.style.height)).toEqual(["0%", "25%", "100%"]);
    act(() => {
      for (let i = 0; i < 100; i++) microphone.level!(0.5);
    });
    expect(document.querySelectorAll(".waveform > span")).toHaveLength(bars.length);
  });

  it("Escape stops it, and closes nothing around it", async () => {
    show();
    await listen();
    const outside = vi.fn();
    document.addEventListener("keydown", outside);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(dictation.stopped).toEqual(["d-1"]);
    expect(outside).not.toHaveBeenCalled();
    act(() => dictation.end());
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(outside).toHaveBeenCalledTimes(1);
    document.removeEventListener("keydown", outside);
  });

  it("writes at the cursor, and leaves it after the words", async () => {
    const box = show("Please today");
    box.focus();
    box.setSelectionRange(6, 6);
    await listen();
    act(() => dictation.hear("fix the login"));
    expect(box.value).toBe("Please fix the login today");
    expect(box.selectionStart).toBe("Please fix the login".length);
  });

  it("can be edited as soon as it stops, and the last words still find their place", async () => {
    const box = show();
    await listen();
    act(() => dictation.hear("fix the log"));
    await tap("Stop dictating");
    expect(box.readOnly).toBe(false);
    expect(sendable()).toBe(false);
    fireEvent.change(box, { target: { value: "fix the log today" } });
    act(() => dictation.hear("fix the login"));
    expect(box.value).toBe("fix the login today");
    fireEvent.change(box, { target: { value: "mend it" } });
    act(() => dictation.hear("fix the login page"));
    expect(box.value).toBe("mend it");
    act(() => dictation.end());
    expect(sendable()).toBe(true);
  });

  it("gives up the dictation of another box when it starts", async () => {
    render(
      <>
        <Box label="First" />
        <Box label="Second" />
      </>,
    );
    const press = async (at: number) => {
      const button = document.querySelectorAll(".mic")[at];
      await act(async () => {
        fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
        fireEvent.pointerUp(button, { button: 0, pointerId: 1 });
      });
    };
    await press(0);
    await press(1);
    expect(microphone.stops).toBe(1);
    act(() => dictation.hear("fix it"));
    const [first, second] = screen.getAllByRole<HTMLTextAreaElement>("textbox");
    expect([first.value, second.value]).toEqual(["", "fix it"]);
    expect([first.readOnly, second.readOnly]).toEqual([false, true]);

    // Stopped, not given up: its last words still come.
    await press(1);
    await press(0);
    act(() => dictation.hear("fix it now", "d-2"));
    expect(second.value).toBe("fix it now");
  });

  it("works from the keyboard: Enter starts it and stops it", async () => {
    show();
    const user = userEvent.setup();
    mic("Dictate").focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(mic("Stop dictating")).toBeTruthy());
    await user.keyboard("{Enter}");
    expect(dictation.stopped).toEqual(["d-1"]);
  });

  it("sends the microphone's PCM with the dictation's id", async () => {
    show();
    await tap("Dictate");
    await waitFor(() => expect(microphone.send).not.toBeNull());
    microphone.send!(new ArrayBuffer(3200));
    expect(dictation.audio).toEqual([{ id: "d-1", bytes: 3200 }]);
  });

  it.each(["speech", "microphone", "keyboard"] as const)(
    "refused by the system (%s), it says so in a line with a link to System Settings",
    async (fix) => {
      show();
      dictation.failStart = { error: "cuadrilla may not use it.", fix };
      await tap("Dictate");
      expect((await screen.findByRole("alert")).textContent).toContain("may not use it.");
      await userEvent.click(screen.getByRole("button", { name: "Open System Settings" }));
      expect(dictation.opened).toEqual([fix]);
      expect(mic("Dictate")).toBeTruthy();
      expect(openSettings).not.toHaveBeenCalled();
    },
  );

  it("links to its settings when the engine chosen lacks something, and never opens them itself", async () => {
    show();
    dictation.failStart = { error: "Dictation with Deepgram needs an API key.", fix: "settings" };
    await tap("Dictate");
    const link = await screen.findByRole("button", { name: "Dictation settings" });
    expect(openSettings).not.toHaveBeenCalled();
    await userEvent.click(link);
    expect(openSettings).toHaveBeenCalledWith("Dictation");
  });

  it("says so when the page may not have the microphone, and gives the dictation up", async () => {
    show();
    microphone.fail = new DOMException("Permission denied", "NotAllowedError");
    await tap("Dictate");
    expect((await screen.findByRole("alert")).textContent).toContain("may not use the microphone");
    expect(dictation.cancelled).toBe(1);
    expect(mic("Dictate")).toBeTruthy();
  });

  it("says why when the dictation fails, and keeps the words it had", async () => {
    const box = show();
    await tap("Dictate");
    await waitFor(() => expect(mic("Stop dictating")).toBeTruthy());
    act(() => dictation.hear("fix the login"));
    act(() => dictation.end("Deepgram ended the dictation (1011: NET-0000)."));
    expect(screen.getByRole("alert").textContent).toContain("1011");
    expect(box.value).toBe("fix the login");
    expect(microphone.stops).toBe(1);
    expect(box.readOnly).toBe(false);
  });

  it("stops its dictation when it goes away", async () => {
    const { unmount } = render(<Box />);
    await tap("Dictate");
    await waitFor(() => expect(mic("Stop dictating")).toBeTruthy());
    unmount();
    expect(dictation.stopped).toEqual(["d-1"]);
    expect(microphone.stops).toBe(1);
  });
});
