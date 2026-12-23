// The lines of a file's diff, with their numbers before and after the change.

import { Fragment, type ReactNode } from "react";

import type { DiffLine } from "../../main/diff";

const SIGN = { context: " ", add: "+", del: "-", hunk: "" } as const;

export function DiffTable({
  label,
  lines,
  under,
}: {
  label?: string;
  lines: readonly DiffLine[];
  /** What goes under a line, such as its review threads. */
  under?(line: DiffLine): ReactNode;
}) {
  return (
    <table className="diff-table" aria-label={label}>
      <tbody>
        {lines.map((line, index) => {
          const below = under?.(line);
          return (
            <Fragment key={index}>
              <tr className="line" data-kind={line.kind}>
                <td className="old">{line.oldLine ?? ""}</td>
                <td className="new">{line.newLine ?? ""}</td>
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
