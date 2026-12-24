// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Dictation, HOLD_MS, joinSpoken } from "../src/renderer/dictation/Dictation";
import { fakeDictation, type FakeDictation, MODEL_BYTES } from "./fixtures/dictation";

// The microphone: what the button started, and the PCM a test makes it send.
const microphone = vi.hoisted(() => ({
  send: null as ((pcm: ArrayBuffer) => void) | null,
  stops: 0,
  fail: null as Error | null,
}));
vi.mock("../src/renderer/dictation/capture", () => ({
  startCapture: async (send: (pcm: ArrayBuffer) => void) => {
    if (microphone.fail !== null) throw microphone.fail;
    microphone.send = send;
    return { stop: () => microphone.stops++ };
  },
}));

let dictation: FakeDictation;
let now: number;

beforeEach(() => {
  dictation = fakeDictation();
  window.openfleet = { dictation: dictation.api } as unknown as typeof window.openfleet;
  microphone.send = null;
  microphone.stops = 0;
  microphone.fail = null;
  now = 1000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Box({ initial = "" }: { initial?: string }) {
  const [text, setText] = useState(initial);
  const [active, setActive] = useState(false);
  return (
    <>
      <textarea
        aria-label="Box"
        value={text}
        readOnly={active}
        onChange={(event) => setText(event.target.value)}
      />
      <Dictation value={text} onChange={setText} onActive={setActive} />
    </>
  );
}

function show(initial?: string) {
  render(<Box initial={initial} />);
  return screen.getByRole("textbox", { name: "Box" }) as HTMLTextAreaElement;
}

const mic = (name: string) => screen.getByRole("button", { name });

/** A tap: pressed and released at once. */
async function tap(name: string) {
  const button = mic(name);
  await act(async () => {
    fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(button, { button: 0, pointerId: 1 });
  });
}

describe("joinSpoken", () => {
  it("puts what was said after the text, with a space between", () => {
    expect(joinSpoken("", "fix the login")).toBe("fix the login");
    expect(joinSpoken("Please", "fix it")).toBe("Please fix it");
    expect(joinSpoken("Please\n", "fix it")).toBe("Please\nfix it");
    expect(joinSpoken("Please", "")).toBe("Please");
  });
});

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

  it("released while it starts, it stops as soon as it has started", async () => {
    show();
    let open!: () => void;
    const start = dictation.api.start;
    dictation.api.start = () => new Promise((resolve) => (open = () => resolve(start())));
    const button = mic("Dictate");
    fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
    await waitFor(() => expect(mic("Starting dictation")).toBeTruthy());
    now += HOLD_MS;
    fireEvent.pointerUp(button, { button: 0, pointerId: 1 });
    expect(dictation.stopped).toEqual([]);
    await act(async () => open());
    await waitFor(() => expect(dictation.stopped).toEqual(["d-1"]));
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

  it("asks for a key first, keeps it, then dictates", async () => {
    dictation.key = null;
    show();
    await tap("Dictate");
    const field = await screen.findByLabelText("Deepgram API key", { selector: "input" });
    expect(dictation.started).toEqual([]);
    const user = userEvent.setup();
    await user.type(field, "dg-new-key{Enter}");
    expect(dictation.key).toBe("dg-new-key");
    await waitFor(() => expect(dictation.started).toEqual(["d-1"]));
    expect(screen.queryByLabelText("Deepgram API key", { selector: "input" })).toBeNull();
  });

  it("forgets the key, and cancels the form with Escape", async () => {
    dictation.key = null;
    show();
    await tap("Dictate");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: "Dictation settings" })).toBeNull();

    dictation.key = "dg-old";
    dictation.failStart = new Error("Couldn't reach Deepgram, or it refused the API key.");
    await tap("Dictate");
    await user.click(await screen.findByRole("button", { name: "Dictation settings" }));
    await user.click(await screen.findByRole("button", { name: "Forget key" }));
    expect(dictation.key).toBeNull();

    await tap("Dictate");
    const field = await screen.findByLabelText("Deepgram API key", { selector: "input" });
    await user.type(field, "{Escape}");
    expect(screen.queryByRole("group", { name: "Dictation settings" })).toBeNull();
  });

  it("dictates on this machine once chosen, with no key and no form", async () => {
    dictation.key = null;
    dictation.engine = "local";
    dictation.server = "/opt/homebrew/bin/whisper-server";
    dictation.model = true;
    show();
    await tap("Dictate");
    await waitFor(() => expect(dictation.started).toEqual(["d-1"]));
    expect(screen.queryByRole("group", { name: "Dictation settings" })).toBeNull();
  });

  it("sets up dictation on this machine: whisper.cpp, then the model's download", async () => {
    dictation.key = null;
    show();
    await tap("Dictate");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("radio", { name: "On this machine" }));
    expect(screen.getByText(/brew install whisper-cpp/)).toBeTruthy();
    const dictate = screen.getByRole("button", { name: "Dictate on this machine" });
    expect((dictate as HTMLButtonElement).disabled).toBe(true);

    dictation.server = "/usr/local/bin/whisper-server";
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await user.click(await screen.findByRole("button", { name: "Download the speech model (148 MB)" }));
    act(() => dictation.downloaded(MODEL_BYTES / 2));
    expect(screen.getByRole("status").textContent).toContain("50%");
    await act(async () => dictation.finishDownload());
    await waitFor(() => expect((dictate as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole("status")).toBeNull();

    await user.click(dictate);
    expect(dictation.engine).toBe("local");
    await waitFor(() => expect(dictation.started).toEqual(["d-1"]));
  });

  it("says why the model's download failed, and offers it again", async () => {
    dictation.engine = "local";
    dictation.server = "/usr/local/bin/whisper-server";
    show();
    await tap("Dictate");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Download the speech model/ }));
    await act(async () => dictation.finishDownload("Couldn't download the speech model."));
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't download");
    expect(screen.getByRole("button", { name: /Download the speech model/ })).toBeTruthy();
    expect(dictation.model).toBe(false);
  });

  it("opens the settings on a right-click, and goes back to Deepgram with the key it keeps", async () => {
    dictation.engine = "local";
    show();
    fireEvent.contextMenu(mic("Dictate"));
    const user = userEvent.setup();
    const deepgram = await screen.findByRole("radio", { name: "Deepgram" });
    expect((screen.getByRole("radio", { name: "On this machine" }) as HTMLInputElement).checked).toBe(true);
    await user.click(deepgram);
    expect(screen.getByPlaceholderText("Saved key")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save and dictate" }));
    expect(dictation.engine).toBe("deepgram");
    expect(dictation.key).toBe("dg-secret-123");
    await waitFor(() => expect(dictation.started).toEqual(["d-1"]));
  });

  it("says why it couldn't start, and lets the microphone go", async () => {
    show();
    microphone.fail = new Error("Permission denied");
    await tap("Dictate");
    expect((await screen.findByRole("alert")).textContent).toContain("Permission denied");
    expect(dictation.stopped).toEqual(["d-1"]);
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
