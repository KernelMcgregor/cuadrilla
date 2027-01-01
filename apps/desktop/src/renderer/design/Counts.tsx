// Numbers that change while they show: a count, and the lines added and removed (+22 −3).

import { useCountMotion } from "./motion";

/** A count, which rolls to its new value. Above `most` it says that it is more. One that is `drawn`
 *  is no text of the page (controls.css), for a button whose label can't hold it. */
export function Count({
  value,
  sign = "",
  most = Infinity,
  drawn = false,
}: {
  value: number;
  sign?: string;
  most?: number;
  drawn?: boolean;
}) {
  const shown = value > most ? `${most}+` : `${sign}${value}`;
  return (
    <span className="rolling" ref={useCountMotion<HTMLSpanElement>(value, shown)}>
      {drawn ? <span data-count={shown} /> : <span>{shown}</span>}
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
