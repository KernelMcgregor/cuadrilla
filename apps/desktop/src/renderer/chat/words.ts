// How the chat names things: a workflow or a step by its id, a time of day, how long ago.

/** `approve-plan` as "Approve plan". */
export function spoken(id: string): string {
  const words = id.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The time of day here of the service's timestamp, which is in UTC: 14:02. */
export function clock(ts: string): string {
  const at = new Date(ts);
  return Number.isNaN(at.getTime())
    ? ""
    : at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;

/** "1 hour ago"; "" for no time. */
export function longAgo(iso: string | null | undefined, now = Date.now()): string {
  const at = Date.parse(iso ?? "");
  if (Number.isNaN(at)) return "";
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return count(minutes, "minute");
  if (minutes < 24 * 60) return count(Math.floor(minutes / 60), "hour");
  return count(Math.floor(minutes / (24 * 60)), "day");
}

/** A text's first line, cut short. */
export function short(text: string, chars = 60): string {
  const first = text.trim().split("\n", 1)[0] ?? "";
  return first.length > chars ? `${first.slice(0, chars - 1)}…` : first;
}
