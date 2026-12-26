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

/** As large a corner as half a row allows. */
const R = MIDDLE;

function pathOf({ kind, from, to }: Line): string {
  const [a, b] = [x(from), x(to)];
  const right = b > a;
  if (a === b) {
    const [top, bottom] = [kind === "out" ? MIDDLE : 0, kind === "in" ? MIDDLE : ROW_HEIGHT];
    return `M${a} ${top}V${bottom}`;
  }
  // Lanes that shift aside to fill a gap.
  if (kind === "through")
    return `M${a} 0C${a} ${MIDDLE} ${b} ${MIDDLE} ${b} ${ROW_HEIGHT}`;
  // Into the base's lane, as the design draws it: several at once stay apart. It ends under the node.
  if (kind === "in" && to === 0) return `M${a} 0C${a} 16 ${b} 8 ${b} ${MIDDLE + 4}`;
  // Else level with the node, with a round corner at the lane.
  if (kind === "in")
    return `M${a} 0A${R} ${R} 0 0 ${right ? 0 : 1} ${right ? a + R : a - R} ${MIDDLE}H${b}`;
  return `M${a} ${MIDDLE}H${right ? b - R : b + R}A${R} ${R} 0 0 ${right ? 1 : 0} ${b} ${ROW_HEIGHT}`;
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
    <div className="lanes-on" style={{ width: lanesWidth(columns) }}>
      <svg className="lanes" width="100%" height="100%" aria-hidden>
        {[...on].map(([column, colour]) => (
          <line key={column} data-lane={colour} x1={x(column)} x2={x(column)} y1="0" y2="100%" />
        ))}
      </svg>
    </div>
  );
}
