// The lines of a file's diff, with their numbers before and after the change.

import { Fragment, type ReactNode } from "react";

import type { DiffLine } from "../../main/diff";

export const SIGN = { context: " ", add: "+", del: "-", hunk: "" } as const;

export function DiffTable({
  label,
  lines,
  under,
  onPick,
}: {
  label?: string;
  lines: readonly DiffLine[];
  /** What goes under a line, such as its review threads. */
  under?(line: DiffLine, index: number): ReactNode;
  /** Given, a line's number is a button that picks it (to comment on it): the number after
   *  the change, or before it for a removed line. */
  onPick?(line: DiffLine, index: number): void;
}) {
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
  return (
    <table className="diff-table" aria-label={label}>
      <tbody>
        {lines.map((line, index) => {
          const below = under?.(line, index);
          return (
            <Fragment key={index}>
              <tr className="line" data-kind={line.kind}>
                <td className="old">{number(line, index, "old")}</td>
                <td className="new">{number(line, index, "new")}</td>
                <td className="text">
                  {SIGN[line.kind]}
                  {line.text}
                </td>
              </tr>
              {below && (
                <tr className="threads">
                  <td colSpan={3}>{below}</td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
