// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Announce, PAUSE_MS } from "../src/renderer/design/Announce";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const said = () => screen.getByRole("status", { name: "Doing" }).textContent;
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));

it("says a change at once, then only the latest after the pause", () => {
  const show = (text: string) => <Announce label="Doing" text={text} pause={PAUSE_MS} />;
  const { rerender } = render(show("reading a file"));
  pass(0);
  expect(said()).toBe("reading a file");

  rerender(show("editing a file"));
  pass(2_000);
  rerender(show("running the tests"));
  pass(2_000);
  expect(said()).toBe("reading a file");
  pass(PAUSE_MS);
  expect(said()).toBe("running the tests");

  // Nothing to say any more is no news to wait for.
  rerender(show(""));
  pass(0);
  expect(said()).toBe("");
});
