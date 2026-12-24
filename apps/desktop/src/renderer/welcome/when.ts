// When a recent folder was opened last, in a word.

import { ago } from "../chats/list";

/** `4m` or `2h` today, `yesterday`, the weekday within a week, else the date; nothing when it is
 *  not known. */
export function lastOpened(at: number | null, now = Date.now()): string {
  if (at === null) return "";
  const day = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  const past = Math.round((day(now) - day(at)) / 86_400_000);
  if (past === 1) return "yesterday";
  if (past > 1 && past < 6) return new Date(at).toLocaleDateString(undefined, { weekday: "short" });
  return ago(new Date(at).toISOString(), now);
}
