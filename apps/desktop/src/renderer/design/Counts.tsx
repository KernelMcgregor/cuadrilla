// Numbers that change while they show: a count, and the lines added and removed (+22 −3).

import { useCountMotion } from "./motion";

/** A count, which rolls to its new value. Above `most` it says that it is more. */
export function Count({ value, sign = "", most = Infinity }: { value: number; sign?: string; most?: number }) {
  const shown = value > most ? `${most}+` : `${sign}${value}`;
  return (
    <span className="rolling" ref={useCountMotion<HTMLSpanElement>(value, shown)}>
      <span>{shown}</span>
    </span>
  );
}

export function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="counts">
      <span className="added">
        <Count value={added} sign="+" />
      </span>{" "}
      <span className="removed">
        <Count value={removed} sign="−" />
      </span>
    </span>
  );
}
