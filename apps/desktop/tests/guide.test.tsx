// @vitest-environment jsdom
// The first chat's guide (guide/): when it shows, its steps, and what each points at.

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Guide } from "../src/renderer/guide/Guide";
import { guideShows, stepsFor } from "../src/renderer/guide/steps";
import { parseLayout, type Guided } from "../src/renderer/layout/model";

const ABOUTS = [true, false].flatMap((team) => [true, false].map((noGit) => ({ team, noGit })));

const box = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;

afterEach(cleanup);

describe("guideShows", () => {
  it("shows over the folder's first chat, or goes on where it was left", () => {
    expect(guideShows(0, 0)).toBe(false);
    expect(guideShows(0, 1)).toBe(true);
    expect(guideShows(0, 2)).toBe(false);
    expect(guideShows(2, 5)).toBe(true);
  });

  it("never shows again once done", () => {
    expect(guideShows("done", 1)).toBe(false);
  });
});

describe("the steps", () => {
  it.each(ABOUTS)("are as many as a layout keeps, with %j", (about) => {
    const { length } = stepsFor(about);
    expect(parseLayout({ version: 2, guide: length - 1 }).guide).toBe(length - 1);
    expect(parseLayout({ version: 2, guide: length }).guide).toBe(0);
  });

  it("speak of applying, not of branches, in a folder without Git", () => {
    const said = (noGit: boolean) =>
      stepsFor({ team: true, noGit }).map(({ text, aside }) => `${text} ${aside}`).join(" ");
    expect(said(true)).toContain("Apply to folder");
    expect(said(true)).not.toMatch(/branch|worktree|pull request/);
    expect(said(false)).not.toContain("Apply to folder");
  });
});

describe("Guide", () => {
  const onStep = vi.fn();
  function Guided({ from = 0, noGit = false }) {
    const [at, setAt] = useState<Guided>(from);
    return (
      <>
        <button type="button" role="tab" id="tab-chat">Chat</button>
        <button type="button" role="tab" id="tab-team">Team</button>
        {at !== "done" && (
          <Guide
            at={at}
            about={{ team: true, noGit }}
            onStep={(next) => {
              onStep(next);
              setAt(next);
            }}
          />
        )}
      </>
    );
  }
  afterEach(() => {
    onStep.mockClear();
    vi.restoreAllMocks();
  });
  const card = () => screen.getByRole("dialog");
  const press = (name: string | RegExp) =>
    userEvent.click(within(card()).getByRole("button", { name }));

  it("goes through its steps, and back, to its end", async () => {
    render(<Guided />);
    expect(card().textContent).toContain("1 of 5");
    expect(within(card()).queryByRole("button", { name: "Back" })).toBeNull();
    await press("Next: who's working");
    expect(screen.getByRole("dialog", { name: "Who's working" })).toBe(document.activeElement);
    await press("Back");
    for (const _ of [1, 2, 3, 4]) await press(/^Next: /);
    expect(card().textContent).toContain("5 of 5");
    await press("Got it");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onStep.mock.calls.flat()).toEqual([1, 0, 1, 2, 3, 4, "done"]);
  });

  it("is skipped with its link, or with Escape", async () => {
    render(<Guided />);
    await press("Skip the guide");
    expect(onStep).toHaveBeenLastCalledWith("done");
    cleanup();
    onStep.mockClear();
    render(<Guided from={1} />);
    await userEvent.keyboard("{Escape}");
    expect(onStep).toHaveBeenLastCalledWith("done");
  });

  it("lights what the step is about, else the Chat tab, and stays in the window", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.id === "tab-team") return box(430, 83, 46, 37);
      return this.id === "tab-chat" ? box(5, 88, 40, 30) : box(0, 0, 0, 0);
    });
    render(<Guided from={1} />);
    const light = () => document.querySelector<HTMLElement>(".guide-light")!.style;
    expect([light().left, light().top, light().width, light().height]).toEqual(["418px", "88px", "62px", "30px"]);
    expect([card().style.left, card().style.top]).toEqual(["380px", "132px"]);
    cleanup();
    render(<Guided from={2} />);
    expect(light().left).toBe("-7px");
    expect(card().style.left).toBe("16px");
  });

  it("explains its own words, and Escape then closes only that", async () => {
    render(<Guided from={1} />);
    const word = within(card()).getByText("worktree");
    await userEvent.hover(word);
    expect((await screen.findByRole("tooltip")).textContent).toContain("separate copy");
    word.focus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(onStep).not.toHaveBeenCalled();
  });
});
