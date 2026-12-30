// @vitest-environment jsdom
// Settings > Dictation: the engine, and what the chosen one needs.

import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { DictationSettings } from "../src/renderer/settings/DictationSettings";
import { fakeDictation, type FakeDictation, MODEL_BYTES } from "./fixtures/dictation";

let dictation: FakeDictation;

beforeEach(() => {
  dictation = fakeDictation(null);
  window.openfleet = { dictation: dictation.api } as unknown as typeof window.openfleet;
});
afterEach(cleanup);

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const pressed = (name: string) =>
  vi.waitFor(() => expect(button(name).getAttribute("aria-pressed")).toBe("true"));

it("starts with the Mac's own, which needs nothing", async () => {
  render(<DictationSettings />);
  await pressed("This Mac");
  expect(screen.queryByLabelText("Deepgram API key")).toBeNull();
  expect(screen.queryByText("Speech model")).toBeNull();
});

it("keeps a Deepgram key, never shows it, and forgets it", async () => {
  render(<DictationSettings />);
  await pressed("This Mac");
  await userEvent.click(button("Deepgram"));
  await pressed("Deepgram");
  expect(dictation.engine).toBe("deepgram");

  await userEvent.type(screen.getByLabelText("Deepgram API key"), "dg-new-key{Enter}");
  expect(dictation.key).toBe("dg-new-key");
  const field = await screen.findByPlaceholderText<HTMLInputElement>("Saved key");
  expect(field.value).toBe("");
  await userEvent.click(button("Forget key"));
  expect(dictation.key).toBeNull();
  expect(await screen.findByPlaceholderText("Paste an API key")).toBeTruthy();
});

it("sets whisper.cpp up: the program, then its model's download", async () => {
  dictation.engine = "local";
  render(<DictationSettings />);
  expect(await screen.findByText(/brew install whisper-cpp/)).toBeTruthy();
  dictation.server = "/usr/local/bin/whisper-server";
  await userEvent.click(button("Check again"));
  expect(await screen.findByText("Installed")).toBeTruthy();

  await userEvent.click(button("Download"));
  act(() => dictation.downloaded(MODEL_BYTES / 2));
  expect(screen.getByRole("status").textContent).toContain("50%");
  await act(async () => dictation.finishDownload("Couldn't download the speech model."));
  expect((await screen.findByRole("alert")).textContent).toContain("Couldn't download");
  await userEvent.click(button("Download"));
  await act(async () => dictation.finishDownload());
  expect(await screen.findByText("Downloaded")).toBeTruthy();
});

it("offers no recognition of the computer's own where there is none", async () => {
  dictation.mac = false;
  render(<DictationSettings />);
  expect(await screen.findByText(/has none of its own/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "This Mac" })).toBeNull();
});
