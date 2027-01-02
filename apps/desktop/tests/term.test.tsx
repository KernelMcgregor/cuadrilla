// @vitest-environment jsdom
// The app's own words and their tooltip (design/glossary.ts, design/Term.tsx).

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Button } from "../src/renderer/design/Button";
import { GLOSSARY, wordOf } from "../src/renderer/design/glossary";
import { Term, useTerm } from "../src/renderer/design/Term";

afterEach(cleanup);

describe("the glossary", () => {
  it("explains the app's own words, whatever their capitals", () => {
    expect(Object.keys(GLOSSARY).sort()).toEqual(
      [
        "apply to folder", "branch", "code map", "convention", "decision", "fact", "gotcha", "lead",
        "learned from you", "profile", "review", "worker", "worktree",
      ],
    );
    expect(wordOf("Worker")).toBe("worker");
    expect(wordOf("reviewer")).toBeNull();
    expect(wordOf("constructor")).toBeNull();
  });

  it("is the one in docs/concepts.md, word for word", () => {
    const concepts = readFileSync(join(__dirname, "../../../docs/concepts.md"), "utf8");
    const section = concepts.split(/^## /m).find((each) => each.startsWith("Glossary\n")) ?? "";
    const rows = [...section.matchAll(/^\| \*\*(.+?)\*\* \| (.+?) \|$/gm)];
    expect(Object.fromEntries(rows.map(([, word, meaning]) => [word.toLowerCase(), meaning]))).toEqual(GLOSSARY);
  });
});

describe("a word's tooltip", () => {
  it("opens under the pointer after a moment, and goes with it", async () => {
    render(<Term word="lead">Lead</Term>);
    await userEvent.hover(screen.getByText("Lead"));
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect((await screen.findByRole("tooltip")).textContent).toBe(GLOSSARY.lead);
    // The pointer may go into it.
    await userEvent.hover(screen.getByRole("tooltip"));
    await new Promise((done) => setTimeout(done, 200));
    expect(screen.getByRole("tooltip")).toBeTruthy();
    await userEvent.unhover(screen.getByRole("tooltip"));
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  });

  it("opens at once with the keyboard, and Escape puts it away", async () => {
    render(<Term word="branch">branch</Term>);
    await userEvent.tab();
    expect(screen.getByRole("tooltip").textContent).toBe(GLOSSARY.branch);
    expect(screen.getByText("branch").getAttribute("aria-description")).toBe(GLOSSARY.branch);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("is no stop where the word repeats, and nothing where there is nothing to explain", async () => {
    const { container } = render(
      <>
        <Term word="worker" stop={false}>worker</Term>
        <Term word={null}>reviewer</Term>
      </>,
    );
    await userEvent.tab();
    expect(document.activeElement).toBe(document.body);
    expect(container.querySelectorAll("dfn")).toHaveLength(1);
  });

  it("opens beside a row, on the side that has room, and not over the next rows", async () => {
    function Row() {
      const { props, tip } = useTerm("gotcha", { beside: true });
      return (
        <>
          <button {...props}>Gotchas</button>
          {tip}
        </>
      );
    }
    const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(280);
    const at = vi.spyOn(HTMLButtonElement.prototype, "getBoundingClientRect");
    try {
      // The window is 1024 wide.
      for (const [x, left] of [[60, "346px"], [740, "454px"]] as const) {
        at.mockReturnValue(new DOMRect(x, 300, 280, 33));
        render(<Row />);
        await userEvent.tab();
        const { style } = screen.getByRole("tooltip");
        expect([style.left, style.top]).toEqual([left, "300px"]);
        cleanup();
      }
    } finally {
      width.mockRestore();
      at.mockRestore();
    }
  });

  it("goes away when the control that has it is used", async () => {
    function Apply() {
      const { props, tip } = useTerm("apply to folder");
      return (
        <>
          <Button {...props}>Apply to folder</Button>
          {tip}
        </>
      );
    }
    render(<Apply />);
    const button = screen.getByRole("button", { name: "Apply to folder" });
    await userEvent.hover(button);
    await screen.findByRole("tooltip");
    await userEvent.click(button);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
