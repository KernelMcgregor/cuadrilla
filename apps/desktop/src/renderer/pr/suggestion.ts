// A comment's text split at its suggestion blocks: the lines a reviewer, often a bot, proposes
// in place of those the thread is on. Everything else stays text as it was written, HTML
// comments included: what an agent would be sent is what the user sees.

export interface BodyPart {
  kind: "text" | "suggestion";
  text: string;
}

// GitHub's block, and GitLab's with its line range (`suggestion:-0+1`). Any other word after
// the fence leaves the block as text, so none is hidden.
const SUGGESTION =
  /^[ \t]*(`{3,})suggestion(?::-\d+\+\d+)?[ \t]*\r?\n([\s\S]*?)^[ \t]*\1[ \t]*$/gm;

export function bodyParts(body: string): BodyPart[] {
  const parts: BodyPart[] = [];
  const text = (from: number, to?: number) => {
    const piece = body.slice(from, to).trim();
    if (piece !== "") parts.push({ kind: "text", text: piece });
  };
  let end = 0;
  for (const match of body.matchAll(SUGGESTION)) {
    text(end, match.index);
    parts.push({ kind: "suggestion", text: match[2].replace(/\r?\n$/, "") });
    end = match.index + match[0].length;
  }
  text(end);
  return parts;
}
