// What the composer attaches to a message: a file of the agent's worktree (by its path, which
// the agent reads itself), the text selected in its terminal, one hunk of its changes, or an
// element selected in the preview. They are written into the message, so a queued message and
// one sent now carry them alike.

import type { PickedElement } from "../../main/elementPick";

export type Attachment =
  | { kind: "file"; path: string }
  | { kind: "terminal"; text: string }
  | { kind: "hunk"; path: string; header: string; text: string }
  | ({ kind: "element" } & PickedElement);

export interface Hunk {
  /** Its `@@ … @@` line. */
  header: string;
  /** The header and its lines. */
  text: string;
}

/** The hunks of one file's unified diff (agentd's `/code/patch`), without the file headers. */
export function hunks(patch: string): Hunk[] {
  const found: Hunk[] = [];
  let lines: string[] | null = null;
  const close = () => {
    if (lines === null) return;
    // An empty line is a context line whose space was stripped, unless nothing follows it.
    while (lines.length > 1 && lines.at(-1) === "") lines.pop();
    found.push({ header: lines[0], text: lines.join("\n") });
  };
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) {
      close();
      lines = [line];
    } else if (lines !== null && /^([ +\-\\]|$)/.test(line)) {
      lines.push(line);
    }
  }
  close();
  return found;
}

/** A code fence longer than any run of backticks in the text (at least three). */
export function fence(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

function block(text: string, language = ""): string {
  const marks = fence(text);
  return `${marks}${language}\n${text}\n${marks}`;
}

/** Inline code that holds any backticks in the text, on one line: a blank line would end it. */
function code(raw: string): string {
  const text = raw.replace(/\s+/g, " ");
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const marks = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${marks}${pad}${text}${pad}${marks}`;
}

/** An element of the preview. What it says comes from the page, so all of it is code. */
function element(picked: PickedElement): string {
  const { x, y, width, height } = picked.box;
  const styles = Object.entries(picked.styles).map(([name, value]) => `${name}: ${value};`);
  const lines = [
    `An element selected in the preview of ${code(picked.url)}: ${code(`<${picked.tag}>`)}`,
    picked.source === null
      ? "Source: not known; find it by its selector and HTML"
      : `Source: ${code(picked.source)}`,
    picked.components.length > 0 &&
      `React components, the nearest first: ${picked.components.map(code).join(" < ")}`,
    `Selector: ${code(picked.selector)}`,
    picked.text !== "" && `Text: ${code(picked.text)}`,
    `Box: ${Math.round(width)} × ${Math.round(height)} at (${Math.round(x)}, ${Math.round(y)}) in the viewport`,
    styles.length > 0 && `Computed styles:\n${block(styles.join("\n"), "css")}`,
    `HTML:\n${block(picked.html, "html")}`,
    picked.screenshot !== null && `Screenshot: ${code(picked.screenshot)} (read it to see it)`,
  ];
  return lines.filter((line) => line !== false).join("\n");
}

function written(attachment: Attachment): string {
  switch (attachment.kind) {
    case "file":
      return `Attached file: \`${attachment.path}\` (in your worktree)`;
    case "terminal":
      return `Selected in your terminal:\n${block(attachment.text)}`;
    case "hunk":
      return `A hunk of your changes in \`${attachment.path}\`:\n${block(attachment.text, "diff")}`;
    case "element":
      return element(attachment);
  }
}

/** The message with its attachments after it, each a paragraph of its own. */
export function withAttachments(message: string, attachments: Attachment[]): string {
  const parts = [message.trim(), ...attachments.map(written)].filter((part) => part !== "");
  return parts.join("\n\n");
}

/** The attachment in a few words, for its chip. */
export function label(attachment: Attachment): string {
  switch (attachment.kind) {
    case "file":
      return attachment.path;
    case "terminal": {
      const lines = attachment.text.split("\n").length;
      return `Terminal selection (${lines} ${lines === 1 ? "line" : "lines"})`;
    }
    case "hunk":
      return `${attachment.path} ${attachment.header.match(/^@@[^@]*@@/)?.[0] ?? attachment.header}`;
    case "element": {
      const where = attachment.source ?? attachment.selector;
      const short = where.length > LABEL_WHERE ? `…${where.slice(-(LABEL_WHERE - 1))}` : where;
      return `<${attachment.tag}> ${short}`;
    }
  }
}

/** How much of an element's source or selector its label shows. */
const LABEL_WHERE = 60;
