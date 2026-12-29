// When a commit was made, as History says it: its time today, its day this week, else its date.

const DAY = 24 * 60 * 60 * 1000;

const clock = (at: Date) =>
  at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function day(at: Date, now: Date): string | null {
  if (at.toDateString() === now.toDateString()) return null;
  // The same weekday a week ago would read as today's.
  if (now.getTime() - at.getTime() < 6 * DAY && at < now)
    return at.toLocaleDateString(undefined, { weekday: "short" });
  const year = at.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return at.toLocaleDateString(undefined, { month: "short", day: "numeric", year });
}

/** In a row: `13:28`, `Mon`, `Dec 22`. */
export function shortWhen(iso: string, now = new Date()): string {
  const at = new Date(iso);
  return day(at, now) ?? clock(at);
}

/** Beside the commit: `today 13:12`, `Mon 13:12`. */
export function longWhen(iso: string, now = new Date()): string {
  const at = new Date(iso);
  return `${day(at, now) ?? "today"} ${clock(at)}`;
}
