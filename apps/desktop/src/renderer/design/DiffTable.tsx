// The lines of a file's diff, each with its number, its sign and its text: in one column, or
// split, the file before on the left and after on the right. A line's number is the one after the
// change, or before it for a removed line.

import { Fragment, type ReactNode } from "react";

import type { DiffLine } from "../../main/diff";
import { useNewLines } from "./motion";

export const SIGN = { context: " ", add: "+", del: "-", hunk: "" } as const;

/** What stands between two hunks: the function git names there, or dots. */
const between = (header: string) => header.replace(/^@@.*?@@ ?/, "").trim() || "⋯";

/** A line of the diff and where it is in it. */
type At = readonly [line: DiffLine, index: number];

/** A row of the split view: a hunk's header across both sides, or a line before the change
 *  (left) beside one after it (right). A removed line is paired with an added one in the same
 *  run of changes; a context line is on both sides. */
export type SplitRow = { hunk: At } | { left: At | null; right: At | null };

export function splitRows(lines: readonly DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let removed: At[] = [];
  let added: At[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      rows.push({ left: removed[i] ?? null, right: added[i] ?? null });
    }
    removed = [];
    added = [];
  };
  lines.forEach((line, index) => {
    const at: At = [line, index];
    if (line.kind === "del") {
      // A removed line after added ones starts another run.
      if (added.length > 0) flush();
      removed.push(at);
    } else if (line.kind === "add") {
      added.push(at);
    } else {
      flush();
      rows.push(line.kind === "hunk" ? { hunk: at } : { left: at, right: at });
    }
  });
  flush();
  return rows;
}

export function DiffTable({
  label,
  lines,
  under,
  onPick,
  split = false,
  grows = false,
}: {
  label?: string;
  lines: readonly DiffLine[];
  /** What goes under a line, such as its review threads. */
  under?(line: DiffLine, index: number): ReactNode;
  /** Given, a line's number is a button that picks it (to comment on it): the number after
   *  the change, or before it for a removed line. */
  onPick?(line: DiffLine, index: number): void;
  /** The file before and after side by side. */
  split?: boolean;
  /** Lines added to it while it shows fade in. */
  grows?: boolean;
}) {
  const table = useNewLines<HTMLTableElement>(grows ? lines : null);
  // The first hunk's lines say where it starts; the others are set apart.
  const first = lines.findIndex((line) => line.kind === "hunk");
  const gap = ([line, index]: At, columns: number) =>
    index !== first && (
      <tr className="line" data-kind="hunk">
        <td colSpan={columns} className="text">
          {between(line.text)}
        </td>
      </tr>
    );
  const number = (line: DiffLine, index: number, side: "old" | "new") => {
    const value = side === "old" ? line.oldLine : line.newLine;
    const picks = onPick !== undefined && (side === "old") === (line.kind === "del");
    if (value === undefined || !picks) return value ?? "";
    return (
      <button
        type="button"
        className="pick"
        aria-label={`Comment on line ${value}`}
        onClick={() => onPick(line, index)}
      >
        {value}
      </button>
    );
  };
  const below = (found: ReactNode, columns: number) =>
    found ? (
      <tr className="threads">
        <td colSpan={columns}>{found}</td>
      </tr>
    ) : null;

  if (split) {
    const side = (at: At | null, which: "old" | "new") => {
      if (at === null) {
        return (
          <>
            <td className={which} data-side={which} data-kind="empty" />
            <td className="sign" data-side={which} data-kind="empty" />
            <td className="text" data-side={which} data-kind="empty" />
          </>
        );
      }
      const [line, index] = at;
      return (
        <>
          <td className={which} data-side={which} data-kind={line.kind}>
            {number(line, index, which)}
          </td>
          <td className="sign" data-side={which} data-kind={line.kind}>
            {SIGN[line.kind].trim()}
          </td>
          <td className="text" data-side={which} data-kind={line.kind}>
            {line.text}
          </td>
        </>
      );
    };
    return (
      <table ref={table} className="diff-table" data-split aria-label={label}>
        <tbody>
          {splitRows(lines).map((row, key) => {
            if ("hunk" in row) {
              const [line, index] = row.hunk;
              return (
                <Fragment key={key}>
                  {gap(row.hunk, 6)}
                  {below(under?.(line, index), 6)}
                </Fragment>
              );
            }
            const { left, right } = row;
            // A context line is on both sides, and has what goes under it once.
            const ats = (left === right ? [left] : [left, right]).filter((at) => at !== null);
            const found = ats
              .map(([line, index]) => [index, under?.(line, index)] as const)
              .filter(([, each]) => Boolean(each));
            return (
              <Fragment key={key}>
                <tr className="line" data-kind={left === right ? "context" : "change"}>
                  {side(left, "old")}
                  {side(right, "new")}
                </tr>
                {below(
                  found.length > 0 &&
                    found.map(([index, each]) => <Fragment key={index}>{each}</Fragment>),
                  6,
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    );
  }

  return (
    <table ref={table} className="diff-table" aria-label={label}>
      <tbody>
        {lines.map((line, index) => (
          <Fragment key={index}>
            {line.kind === "hunk" ? (
              gap([line, index], 3)
            ) : (
              <tr className="line" data-kind={line.kind}>
                <td className={line.kind === "del" ? "old" : "new"}>
                  {number(line, index, line.kind === "del" ? "old" : "new")}
                </td>
                <td className="sign">{SIGN[line.kind].trim()}</td>
                <td className="text">{line.text}</td>
              </tr>
            )}
            {below(under?.(line, index), 3)}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}
