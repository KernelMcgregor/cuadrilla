// What a screen reader is told of something that changes by itself, politely: when it is done
// with what it is reading. The text is not on the screen; what it tells of is, beside it.

import { useEffect, useRef, useState } from "react";

/** What an agent does changes every few seconds: only its latest is said, this far apart. */
export const PAUSE_MS = 10_000;

export function Announce({
  label,
  text,
  pause = 0,
}: {
  /** What it tells of. */
  label: string;
  text: string;
  /** The least time between two texts, in milliseconds. */
  pause?: number;
}) {
  const [said, setSaid] = useState("");
  const last = useRef(-Infinity);

  useEffect(() => {
    if (text === said) return;
    const wait = text === "" ? 0 : Math.max(0, last.current + pause - Date.now());
    const timer = setTimeout(() => {
      last.current = Date.now();
      setSaid(text);
    }, wait);
    return () => clearTimeout(timer);
  }, [text, said, pause]);

  return (
    <div className="ui-unseen" role="status" aria-label={label}>
      {said}
    </div>
  );
}
