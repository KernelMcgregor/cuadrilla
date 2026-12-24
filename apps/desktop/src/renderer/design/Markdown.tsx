// What an agent wrote, with the Markdown its replies use: paragraphs, headings, lists, tables,
// fenced code, `code`, **bold** and links. It builds elements, never HTML, so nothing in the text
// can become markup; what it does not know stays as written. A link shows its text and address
// and is not followed: an agent's text is not trusted to open pages.

import { Fragment, type ReactNode } from "react";

const INLINE = /(`+)(.+?)\1|\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:[^\s)]+)\)/g;

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let from = 0;
  for (const match of text.matchAll(INLINE)) {
    const [whole, , code, bold, label, address] = match;
    out.push(text.slice(from, match.index));
    const key = match.index;
    if (code !== undefined) out.push(<code key={key}>{code}</code>);
    else if (bold !== undefined) out.push(<strong key={key}>{inline(bold)}</strong>);
    else out.push(<Fragment key={key}>{label === address ? address : `${label} (${address})`}</Fragment>);
    from = match.index + whole.length;
  }
  out.push(text.slice(from));
  return out;
}

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^#{1,6}\s+(.*?)\s*#*$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*(\d+)[.)]\s+(.*)$/;
const RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());

const starts = (line: string) =>
  line.trim() === "" || [FENCE, HEADING, BULLET, NUMBERED].some((each) => each.test(line));

export function Markdown({ text }: { text: string }) {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  /** The run of lines from `at` that match, as items. */
  const items = (at: number, kind: RegExp, group: number) => {
    const found: string[] = [];
    while (at + found.length < lines.length) {
      const match = kind.exec(lines[at + found.length]);
      if (match === null) break;
      found.push(match[group]);
    }
    return found;
  };
  for (let at = 0; at < lines.length; ) {
    const line = lines[at];
    const key = at;
    if (line.trim() === "") {
      at += 1;
    } else if (FENCE.test(line)) {
      const end = lines.findIndex((each, n) => n > at && FENCE.test(each));
      const to = end < 0 ? lines.length : end;
      blocks.push(<pre key={key}>{lines.slice(at + 1, to).join("\n")}</pre>);
      at = to + 1;
    } else if (HEADING.test(line)) {
      blocks.push(
        <p key={key} className="md-title">
          {inline(HEADING.exec(line)?.[1] ?? "")}
        </p>,
      );
      at += 1;
    } else if (BULLET.test(line)) {
      const found = items(at, BULLET, 1);
      blocks.push(
        <ul key={key}>
          {found.map((each, n) => (
            <li key={n}>{inline(each)}</li>
          ))}
        </ul>,
      );
      at += found.length;
    } else if (NUMBERED.test(line)) {
      const found = items(at, NUMBERED, 2);
      blocks.push(
        <ol key={key} start={Number(NUMBERED.exec(line)?.[1] ?? 1)}>
          {found.map((each, n) => (
            <li key={n}>{inline(each)}</li>
          ))}
        </ol>,
      );
      at += found.length;
    } else if (line.includes("|") && RULE.test(lines[at + 1] ?? "") && lines[at + 1].includes("-")) {
      let to = at + 2;
      while (to < lines.length && lines[to].includes("|")) to += 1;
      blocks.push(
        <table key={key}>
          <thead>
            <tr>
              {cells(line).map((cell, n) => (
                <th key={n}>{inline(cell)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {lines.slice(at + 2, to).map((row, n) => (
              <tr key={n}>
                {cells(row).map((cell, m) => (
                  <td key={m}>{inline(cell)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      at = to;
    } else {
      let to = at + 1;
      while (to < lines.length && !starts(lines[to])) to += 1;
      blocks.push(<p key={key}>{inline(lines.slice(at, to).join("\n"))}</p>);
      at = to;
    }
  }
  return <div className="ui-markdown">{blocks}</div>;
}
