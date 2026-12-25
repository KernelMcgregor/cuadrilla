// What you have read in the Inbox. A result leaves it once read, until its chat moves on; a
// decision only loses its highlight, as it still waits for you. Kept per folder beside its layout.

import { useCallback, useEffect, useRef, useState } from "react";

/** The moment of what was read, by what it is: `chat:<id>` or `decision:<id>`. */
export type ReadMarks = Readonly<Record<string, string>>;

/** Older marks give way to newer ones. */
const MOST = 500;

export function parseMarks(stored: unknown): ReadMarks {
  const marks = (stored as { read?: unknown } | null)?.read;
  if (typeof marks !== "object" || marks === null || Array.isArray(marks)) return {};
  return Object.fromEntries(
    Object.entries(marks).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

const merged = (marks: ReadMarks, added: ReadMarks): ReadMarks =>
  Object.fromEntries(
    [
      ...Object.entries(marks).filter(([name]) => !(name in added)),
      ...Object.entries(added),
    ].slice(-MOST),
  );

/** The marks of the folder at `path`, and how to add some; null marks until they are read, so that
 *  nothing shows as new for a moment. */
export function useReadMarks(
  path: string | undefined,
): [ReadMarks | null, (marks: ReadMarks) => void] {
  const [marks, setMarks] = useState<ReadMarks | null>(null);
  const key = path === undefined ? null : `inbox:${path}`;
  /** Marks made in this window, which a read that ends later must not undo. */
  const own = useRef<ReadMarks>({});

  useEffect(() => {
    own.current = {};
    setMarks(null);
    if (key === null) return;
    let current = true;
    window.openfleet.layout
      .load(key)
      .catch(() => null)
      .then((stored) => {
        if (current) setMarks(merged(parseMarks(stored), own.current));
      });
    return () => {
      current = false;
    };
  }, [key]);

  const mark = useCallback(
    (added: ReadMarks) => {
      if (key === null || Object.keys(added).length === 0) return;
      own.current = merged(own.current, added);
      setMarks((now) => (now === null ? now : merged(now, added)));
      const mine = own.current;
      // Added to what is stored now: another window may have marked something since. Marks that
      // can't be read are not written over.
      window.openfleet.layout
        .load(key)
        .then((stored) => window.openfleet.layout.save(key, { read: merged(parseMarks(stored), mine) }))
        .catch((error: unknown) => console.error("The Inbox's marks were not saved:", error));
    },
    [key],
  );
  return [marks, mark];
}
