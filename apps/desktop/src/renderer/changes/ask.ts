// What the Changes tab sends the agent whose worktree a file is in: a change asked of the whole
// file, or a comment on one line of its diff, with the lines around it in a fence as the
// composer writes a hunk (session/attachments.ts).

import type { DiffLine } from "../../main/diff";
import { SIGN } from "../design/DiffTable";
import { fence } from "../session/attachments";

/** Lines of the diff shown before the one commented on, from its hunk. */
const CONTEXT = 3;

/** A line's key, the same when the diff is read again: its kind and numbers. */
export const lineKey = (line: DiffLine): string =>
  `${line.kind}:${line.oldLine ?? ""}:${line.newLine ?? ""}`;

/** The number a comment names: after the change, or before it for a removed line. */
export const lineNumber = (line: DiffLine): number | undefined =>
  line.kind === "del" ? line.oldLine : line.newLine;

/** A change asked of a whole file. */
export function askMessage(path: string, text: string): string {
  return `${text.trim()}\n\nAbout \`${path}\` in your worktree.`;
}

/** A comment on `lines[at]`, with up to CONTEXT lines of its hunk before it. */
export function lineMessage(path: string, lines: readonly DiffLine[], at: number, text: string) {
  const line = lines[at];
  let from = at;
  while (from > 0 && at - from < CONTEXT && lines[from - 1].kind !== "hunk") from -= 1;
  const shown = lines.slice(from, at + 1).map((each) => `${SIGN[each.kind]}${each.text}`);
  const body = shown.join("\n");
  const marks = fence(body);
  const where =
    line.kind === "del"
      ? `On line ${line.oldLine} of \`${path}\` as it was before your change (a line you removed)`
      : `On line ${line.newLine} of \`${path}\` in your worktree`;
  return `${text.trim()}\n\n${where}:\n${marks}diff\n${body}\n${marks}`;
}
