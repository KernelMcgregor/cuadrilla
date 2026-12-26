// A comment's text split at its suggestion blocks: the lines a reviewer, often a bot, proposes
// in place of those the thread is on. Everything else stays text as it was written, HTML
// comments included: what an agent would be sent is what the user sees. Types only are
// imported: the
// renderer shows the blocks, and the main process applies one (./pullView.ts).

import type { ReviewThread } from "@openfleet/forge";

export interface BodyPart {
  kind: "text" | "suggestion";
  text: string;
  /** GitLab's range: the block replaces this many lines above and below the thread's line. */
  range?: { above: number; below: number };
}

// GitHub's block, and GitLab's with its line range (`suggestion:-0+1`). Any other word after
// the fence leaves the block as text, so none is hidden.
const SUGGESTION =
  /^[ \t]*(`{3,})suggestion(?::-(\d+)\+(\d+))?[ \t]*\r?\n([\s\S]*?)^[ \t]*\1[ \t]*$/gm;

export function bodyParts(body: string): BodyPart[] {
  const parts: BodyPart[] = [];
  const text = (from: number, to?: number) => {
    const piece = body.slice(from, to).trim();
    if (piece !== "") parts.push({ kind: "text", text: piece });
  };
  let end = 0;
  for (const match of body.matchAll(SUGGESTION)) {
    text(end, match.index);
    const [, , above, below, lines] = match;
    parts.push({
      kind: "suggestion",
      text: lines.replace(/\r?\n$/, ""),
      ...(above !== undefined && { range: { above: Number(above), below: Number(below) } }),
    });
    end = match.index + match[0].length;
  }
  text(end);
  return parts;
}

/** The suggestion blocks of a comment's text, in order: Apply suggestion names one by its place. */
export const suggestionsOf = (body: string) =>
  bodyParts(body).filter((part) => part.kind === "suggestion");

/** The lines a thread's suggestion replaces, numbered from 1 in the head's file: GitHub's
 *  `startLine` to its line, or GitLab's range around its line. Null on removed lines. */
export function suggestedLines(
  position: NonNullable<ReviewThread["position"]>,
  range?: { above: number; below: number },
): { first: number; last: number } | null {
  const line = position.newLine;
  if (line === undefined) return null;
  if (range !== undefined) return { first: line - range.above, last: line + range.below };
  return { first: position.startLine ?? line, last: line };
}
