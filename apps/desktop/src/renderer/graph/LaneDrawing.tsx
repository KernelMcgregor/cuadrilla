// The lanes of one row of the commit graph and its node. The row's text says the same in words,
// so the drawing is hidden from a screen reader.

import type { Line, Row } from "./lanes";

export const ROW_HEIGHT = 40;
const MIDDLE = ROW_HEIGHT / 2;
const STEP = 22;
const EDGE = 20;

const x = (column: number) => EDGE + column * STEP;

/** How wide the lanes are, up to where the rows' text starts. */
export const lanesWidth = (columns: number): number => Math.max(122, x(columns - 1) + 14);

function pathOf({ kind, from, to }: Line): string {
  const [a, b] = [x(from), x(to)];
  if (kind === "in")
    return a === b
      ? `M${a} 0V${MIDDLE}`
      : `M${a} -4C${a} 12 ${b} 4 ${b} ${MIDDLE}`;
  if (kind === "out")
    return a === b
      ? `M${a} ${MIDDLE}V${ROW_HEIGHT}`
      : `M${a} ${MIDDLE}C${a} 36 ${b} 28 ${b} ${ROW_HEIGHT + 4}`;
  return a === b
    ? `M${a} 0V${ROW_HEIGHT}`
    : `M${a} 0C${a} ${MIDDLE} ${b} ${MIDDLE} ${b} ${ROW_HEIGHT}`;
}

export function Lanes({ row, columns }: { row: Row; columns: number }) {
  return (
    <svg className="lanes" width={lanesWidth(columns)} height={ROW_HEIGHT} aria-hidden>
      {row.lines.map((line) => (
        <path key={`${line.kind}:${line.from}:${line.to}`} data-lane={line.colour} d={pathOf(line)} />
      ))}
      <circle
        data-lane={row.colour}
        data-sync={row.commit.sync ?? undefined}
        cx={x(row.column)}
        cy={MIDDLE}
        r={5}
      />
    </svg>
  );
}

/** The lanes that go on below the row, beside its commit's details, as tall as those are. */
export function LanesOn({ row, columns }: { row: Row; columns: number }) {
  const on = new Map(row.lines.flatMap(({ kind, to, colour }) => (kind === "in" ? [] : [[to, colour]])));
  return (
    <svg className="lanes" width={lanesWidth(columns)} aria-hidden>
      {[...on].map(([column, colour]) => (
        <line key={column} data-lane={colour} x1={x(column)} x2={x(column)} y1="0" y2="100%" />
      ))}
    </svg>
  );
}
