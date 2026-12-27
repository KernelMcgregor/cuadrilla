// @vitest-environment jsdom

// The writing editor's Markdown (skills/Writing.tsx) put back into the text it came from
// (skills/putBack.ts).

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { putBack } from "../src/renderer/skills/putBack";
import Writing from "../src/renderer/skills/Writing";

afterEach(cleanup);

const REPO = join(__dirname, "../../..");
const SKILLS = [".claude/skills", ".agents/skills/vendor", "services/agentd/src/agentd/lead_skills"].flatMap(
  (folder) =>
    readdirSync(join(REPO, folder), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith("SKILL.md"))
      .map((file) => join(folder, file)),
);

describe("putting the editor's text back", () => {
  const source = "# A\nIntro with <500 __words__.\n\n* one\n* two\n\n<!-- keep\n     this -->\n\nEnd.\n";
  const written =
    "# A\n\nIntro with \\<500 **words**.\n\n- one\n- two\n\n\\<!-- keep\nthis -->\n\nEnd.";

  it("gives the file's own text when nothing changed", () => {
    expect(putBack(source, written)).toBe(source);
  });

  it("changes only the block you changed", () => {
    expect(putBack(source, written.replace("- two", "- two\n- \\<tag> three"))).toBe(
      source.replace("* one\n* two", "- one\n- two\n- <tag> three").trimEnd(),
    );
  });

  it("adds, moves and takes out blocks", () => {
    expect(putBack("a\n\n* b\n\nc", "a\n\nnew\n\n- b")).toBe("a\n\nnew\n\n* b");
    expect(putBack("a", "")).toBe("");
    expect(putBack("", "a")).toBe("a");
  });

  it("writes the line under a table's head as people do", () => {
    expect(putBack("", "| a | b |\n| :- | - |\n| c | - |")).toBe("| a | b |\n| :--- | --- |\n| c | - |");
  });

  it("keeps a backslash that means something", () => {
    expect(putBack("", "\\*not bold\\* \\# x C:\\\\dir")).toBe("\\*not bold\\* # x C:\\dir");
    expect(putBack("", "\\# x")).toBe("\\# x");
  });
});

/** A list item that goes on after a list in it: the editor would put its paragraphs together. */
const UNFIT = ".agents/skills/vendor/superpowers/systematic-debugging/SKILL.md";

it("says when a text would not come out as it went in", async () => {
  const text = readFileSync(join(REPO, UNFIT), "utf8");
  const onUnfit = vi.fn();
  render(<Writing text={text} onChange={() => {}} onUnfit={onUnfit} />);
  await waitFor(() => expect(onUnfit).toHaveBeenCalledExactlyOnceWith(text));
});

it.each(SKILLS.filter((file) => file !== UNFIT))("%s comes out of the editor as it went in", async (file) => {
  const text = readFileSync(join(REPO, file), "utf8").replace(/^---\n[\s\S]*?\n---\n+/, "");
  const [onChange, onUnfit] = [vi.fn(), vi.fn()];
  render(<Writing text={text} onChange={onChange} onUnfit={onUnfit} />);
  await screen.findByRole("textbox", { name: "Text" });
  expect(onUnfit).not.toHaveBeenCalled();
  // It says nothing when it would write the text as it is.
  expect(putBack(text, onChange.mock.lastCall?.[0] ?? text)).toBe(text);
});
