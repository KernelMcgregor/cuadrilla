// @vitest-environment jsdom
// Text that is Markdown, drawn (design/Markdown.tsx).

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { isMarkdownFile, Markdown } from "../src/renderer/design/Markdown";

afterEach(cleanup);
const block = (text: string, file = false) =>
  render(<Markdown text={text} file={file} />).container.firstElementChild!;
const line = (text: string, links = true) =>
  render(<Markdown text={text} inline links={links} />).container.innerHTML;

describe("Markdown", () => {
  it("draws bold, code and strikethrough, and an escaped asterisk as one", () => {
    expect(block("**core** adds `a **b**` to 2 * 3 * 4, ~~not 5~~, \\*really\\*").innerHTML).toBe(
      "<p><strong>core</strong> adds <code>a **b**</code> to 2 * 3 * 4, <del>not 5</del>, *really*</p>",
    );
  });

  it("draws headings under the view's own, lists in lists, and fences", () => {
    const drawn = block("## Plan\n- one\n  1. **two**\n\n3. three\n\n```ts\nconst a = `b`;\n\n- c\n```");
    const title = drawn.querySelector('[role="heading"]')!;
    expect([title.textContent, title.getAttribute("aria-level")]).toEqual(["Plan", "3"]);
    expect(drawn.querySelector("ul ol strong")?.textContent).toBe("two");
    expect(drawn.querySelector(":scope > ol")?.getAttribute("start")).toBe("3");
    expect(drawn.querySelector("pre")?.textContent).toBe("const a = `b`;\n\n- c\n");
  });

  it("skips no level in the outline, whichever the text starts with", () => {
    const drawn = block("## a\n\n#### b\n\n### c\n\n# d\n\n## e");
    const levels = [...drawn.querySelectorAll('[role="heading"]')].map((each) => [
      each.textContent,
      each.getAttribute("aria-level"),
      each.getAttribute("data-level"),
    ]);
    expect(levels).toEqual([
      ["a", "3", "2"],
      ["b", "4", "4"],
      ["c", "4", "3"],
      ["d", "3", "1"],
      ["e", "4", "2"],
    ]);
  });

  it("draws a table, each column to its side", () => {
    const drawn = block("| model | MAPE |\n|---|---:|\n| **prophet** | 8.4% |");
    expect([...drawn.querySelectorAll("th, td")].map((cell) => cell.textContent)).toEqual([
      "model",
      "MAPE",
      "prophet",
      "8.4%",
    ]);
    expect(drawn.querySelector("td strong")?.textContent).toBe("prophet");
    expect(drawn.querySelector<HTMLElement>("td:last-child")!.style.textAlign).toBe("right");
    expect(drawn.textContent).not.toContain("|");
  });

  it("draws a task list with its boxes, which can't be ticked here", () => {
    const boxes = [...block("- [x] tests\n- [ ] docs").querySelectorAll("input")];
    expect(boxes.map((box) => [box.checked, box.disabled, box.ariaLabel ?? box.getAttribute("aria-label")])).toEqual([
      [true, true, "Done"],
      [false, true, "To do"],
    ]);
  });

  it("keeps a comment's line ends, and joins a file's", () => {
    expect(block("one\ntwo").querySelector("br")).not.toBeNull();
    expect(block("one\ntwo", true).querySelector("br")).toBeNull();
  });

  it("shows HTML as written and makes no element of it", () => {
    const drawn = block("<img src=x onerror=alert(1)>\n\nand <b>this</b>\n\n<!-- hidden -->");
    expect(drawn.querySelector("img, b")).toBeNull();
    expect(drawn.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(drawn.textContent).toContain("<b>this</b>");
    expect(drawn.textContent).toContain("<!-- hidden -->");
  });

  it("links web and mail addresses, written out too, and nothing else", () => {
    const drawn = block(
      "[docs](https://example.com/a) https://example.com/b [x](javascript:alert) [y](docs/a.md) [z](file:///etc/hosts)",
    );
    const links = [...drawn.querySelectorAll("a")];
    expect(links.map((a) => [a.getAttribute("href"), a.title, a.target])).toEqual([
      ["https://example.com/a", "https://example.com/a", "_blank"],
      ["https://example.com/b", "https://example.com/b", "_blank"],
    ]);
    expect(drawn.textContent).toBe("docs https://example.com/b x y z");
  });

  it("shows images from https, and the words of any other", () => {
    const drawn = block(
      "![a](https://example.com/a.png) ![b](http://example.com/b.png) ![c](file:///c.png) ![d](data:image/png;base64,AA)",
    );
    expect([...drawn.querySelectorAll("img")].map((img) => [img.src, img.alt])).toEqual([
      ["https://example.com/a.png", "a"],
    ]);
    expect(drawn.textContent).toBe(" b c d");
  });

  it("ends an open fence with the text", () => {
    expect(block("```\nhalf").querySelector("pre")?.textContent).toBe("half\n");
  });
});

describe("Markdown in a line", () => {
  it("draws what belongs in a line, with nothing around it", () => {
    expect(line("Use `pnpm`, **not** npm")).toBe("Use <code>pnpm</code>, <strong>not</strong> npm");
  });

  it("starts no block", () => {
    for (const text of ["2. Build", "# 12", "- a", "> b", "---", "| a |\n|---|"]) {
      const { container } = render(<Markdown text={text} inline />);
      expect(container.textContent).toBe(text);
      expect(container.childElementCount).toBe(0);
      cleanup();
    }
  });

  it("shows a link's words in a button", () => {
    expect(line("See [docs](https://example.com)", false)).toBe("See <span>docs</span>");
  });
});

it("knows a Markdown file by its name", () => {
  expect(["README.md", "docs/A.MD", "a.mdx", "md", "notes.txt"].map(isMarkdownFile)).toEqual([
    true,
    true,
    false,
    false,
    false,
  ]);
});
