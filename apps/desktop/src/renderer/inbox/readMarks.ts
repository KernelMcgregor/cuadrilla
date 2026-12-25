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

/** The folder's marks, and how to add some; null marks until they are read, so that nothing shows
 *  as new for a moment. */
export function useReadMarks(
  project: string | undefined,
): [ReadMarks | null, (marks: ReadMarks) => void] {
  const [marks, setMarks] = useState<ReadMarks | null>(null);
  const key = project === undefined ? null : `inbox:${project}`;
  const latest = useRef<ReadMarks>({});

  useEffect(() => {
    if (key === null) return;
    let current = true;
    setMarks(null);
    window.openfleet.layout
      .load(key)
      .catch(() => null)
      .then((stored) => {
        if (!current) return;
        latest.current = parseMarks(stored);
        setMarks(latest.current);
      });
    return () => {
      current = false;
    };
  }, [key]);

  const mark = useCallback(
    (added: ReadMarks) => {
      if (key === null || Object.keys(added).length === 0) return;
      const kept = Object.entries(latest.current).filter(([name]) => !(name in added));
      latest.current = Object.fromEntries([...kept, ...Object.entries(added)].slice(-MOST));
      setMarks(latest.current);
      window.openfleet.layout
        .save(key, { read: latest.current })
        .catch((error: unknown) => console.error("The Inbox's marks were not saved:", error));
    },
    [key],
  );
  return [marks, mark];
}
