// What the composer attaches to a message: a file of the agent's worktree (by its path, which
// the agent reads itself), the text selected in its terminal, or one hunk of its changes. They
// are written into the message, so a queued message and one sent now carry them alike.

export type Attachment =
  | { kind: "file"; path: string }
  | { kind: "terminal"; text: string }
  | { kind: "hunk"; path: string; header: string; text: string };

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

function written(attachment: Attachment): string {
  switch (attachment.kind) {
    case "file":
      return `Attached file: \`${attachment.path}\` (in your worktree)`;
    case "terminal":
      return `Selected in your terminal:\n${block(attachment.text)}`;
    case "hunk":
      return `A hunk of your changes in \`${attachment.path}\`:\n${block(attachment.text, "diff")}`;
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
  }
}
