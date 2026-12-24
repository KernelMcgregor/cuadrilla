// @vitest-environment jsdom
// What an agent wrote, drawn (design/Markdown.tsx).

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Markdown } from "../src/renderer/design/Markdown";

afterEach(cleanup);
const html = (text: string) => render(<Markdown text={text} />).container.firstElementChild!.innerHTML;

describe("Markdown", () => {
  it("draws bold and code, and leaves the rest as written", () => {
    expect(html("**core** adds `a **b**` to 2 * 3 * 4\nand more")).toBe(
      "<p><strong>core</strong> adds <code>a **b**</code> to 2 * 3 * 4\nand more</p>",
    );
  });

  it("draws headings, lists and fences", () => {
    expect(html("## Plan\n- one\n- **two**\n\n3. three\n4. four\n```ts\nconst a = `b`;\n\n- c\n```")).toBe(
      '<p class="md-title">Plan</p><ul><li>one</li><li><strong>two</strong></li></ul>' +
        '<ol start="3"><li>three</li><li>four</li></ol><pre>const a = `b`;\n\n- c</pre>',
    );
  });

  it("draws a table", () => {
    expect(html("| model | MAPE |\n|---|---:|\n| prophet | 8.4% |")).toBe(
      "<table><thead><tr><th>model</th><th>MAPE</th></tr></thead>" +
        "<tbody><tr><td>prophet</td><td>8.4%</td></tr></tbody></table>",
    );
  });

  it("never makes markup of the text, and shows where a link goes instead of following it", () => {
    expect(html("<img src=x onerror=alert(1)>")).toBe("<p>&lt;img src=x onerror=alert(1)&gt;</p>");
    expect(html("[docs](https://example.com/a) [x](javascript:alert)")).toBe(
      "<p>docs (https://example.com/a) [x](javascript:alert)</p>",
    );
  });

  it("ends an open fence with the text", () => {
    expect(html("```\nhalf")).toBe("<pre>half</pre>");
  });
});
