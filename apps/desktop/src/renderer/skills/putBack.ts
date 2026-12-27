// What the writing editor makes of a Markdown text, put back into the text it was opened with. The
// editor writes the whole text anew, in its own way: here each block you didn't change keeps the
// file's own characters, and one you did loses the backslashes it doesn't need. HTML is text, as
// everywhere in the app (ADR 0027), so a tag or a comment stays as written.

import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmStrikethroughFromMarkdown } from "mdast-util-gfm-strikethrough";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTaskListItemFromMarkdown } from "mdast-util-gfm-task-list-item";
import { gfmStrikethrough } from "micromark-extension-gfm-strikethrough";
import { gfmTable } from "micromark-extension-gfm-table";
import { gfmTaskListItem } from "micromark-extension-gfm-task-list-item";

/** For the editor's parser too: no construct of HTML. */
export const NO_HTML = { disable: { null: ["htmlFlow", "htmlText"] } };

/** The Markdown the editor knows, so both read a text alike. */
const parse = (text: string) =>
  fromMarkdown(text, {
    extensions: [gfmStrikethrough(), gfmTable(), gfmTaskListItem(), NO_HTML],
    mdastExtensions: [
      gfmStrikethroughFromMarkdown(),
      gfmTableFromMarkdown(),
      gfmTaskListItemFromMarkdown(),
    ],
  });

/** What a text or a part of it says, whatever characters say it. */
const meaning = (node: object) =>
  JSON.stringify(node, (key, value: unknown) => {
    // An empty line between a list's items is the editor's to choose.
    if (key === "position" || key === "spread") return undefined;
    // A line's end in code in a line is a space.
    const code = value as { type?: string; value: string } | null;
    return code?.type === "inlineCode" ? { ...code, value: code.value.replaceAll("\n", " ") } : value;
  });

export const sameMeaning = (one: string, other: string) =>
  one === other || meaning(parse(one)) === meaning(parse(other));

interface Block {
  start: number;
  end: number;
  said: string;
}

const blocksOf = (text: string): Block[] =>
  parse(text).children.map((node) => ({
    start: node.position!.start.offset!,
    end: node.position!.end.offset!,
    said: meaning(node),
  }));

/** For each of `next`, the block of `source` it is, or null: the longest run in order. */
function matched(source: readonly Block[], next: readonly Block[]): (number | null)[] {
  const longest = Array.from({ length: source.length + 1 }, () => new Array<number>(next.length + 1).fill(0));
  for (let i = source.length - 1; i >= 0; i--)
    for (let j = next.length - 1; j >= 0; j--)
      longest[i][j] =
        source[i].said === next[j].said
          ? longest[i + 1][j + 1] + 1
          : Math.max(longest[i + 1][j], longest[i][j + 1]);
  const found = new Array<number | null>(next.length).fill(null);
  for (let i = 0, j = 0; i < source.length && j < next.length; ) {
    if (source[i].said === next[j].said) found[j++] = i++;
    else if (longest[i + 1][j] >= longest[i][j + 1]) i++;
    else j++;
  }
  return found;
}

/** A block without the backslashes that change nothing: `\<500` is `<500`. One of a pair, as in
 *  `\*so\*`, could go too, but both stay. */
function plain(block: string): string {
  const said = meaning(parse(block));
  let text = block;
  for (let at = text.indexOf("\\"); at !== -1; at = text.indexOf("\\", at + 1)) {
    const next = text[at + 1] ?? "";
    if (!/[!-/:-@[-`{-~]/.test(next)) continue; // a backslash and no more
    const without = text.slice(0, at) + text.slice(at + 1);
    if (!"*`".includes(next) && meaning(parse(without)) === said) text = without;
    else at++; // past what it escapes, which may be a backslash
  }
  // The line under a table's head, as people write it.
  return text.replace(
    /^(?<![^])(\|.*\n)(\|[-:| ]+)$/m,
    (_, head: string, line: string) => head + line.replace(/-+/g, "---"),
  );
}

/** `written`, the editor's text, with what it has in common with `source` as `source` has it. */
export function putBack(source: string, written: string): string {
  if (sameMeaning(source, written)) return source;
  const old = blocksOf(source);
  const next = blocksOf(written);
  const from = matched(old, next);
  const texts = next.map(({ start, end }, n) => {
    const own = from[n];
    return own === null ? plain(written.slice(start, end)) : source.slice(old[own].start, old[own].end);
  });
  if (next.length === 0) return "";
  const joined = texts.reduce((text, block, n) => {
    const [before, own] = [from[n - 1], from[n]];
    const together = before != null && own !== null && own === before + 1;
    return text + (together ? source.slice(old[before].end, old[own].start) : "\n\n") + block;
  });
  return sameMeaning(joined, written) ? joined : written;
}
