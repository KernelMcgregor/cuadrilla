// What the command palette finds: items from every source, matched by the words typed and
// grouped by kind. Plain data, tested without React.

import type { IconName } from "../design/Icon";

/** The groups, in the order they are shown. */
export const GROUPS = ["Chats", "Files", "Commands", "Workflows", "Memory"] as const;

export type Group = (typeof GROUPS)[number];

/** Something that opens in its place in the window, or beside what is open. */
export type Target =
  | { kind: "chat"; id: string; title: string }
  | { kind: "file"; path: string }
  | { kind: "workflow"; project: string; name: string }
  | { kind: "memory"; project: string; title: string };

export interface Item {
  /** Unique among all items. */
  key: string;
  group: Group;
  icon: IconName;
  title: string;
  detail?: string;
  /** Searched too, and not shown: what a memory says. */
  text?: string;
  /** The shortcut that does the same. */
  keys?: string;
  action: Target | { kind: "command"; run(): void };
}

/** How many of each group are shown. */
export const PER_GROUP = 6;

/** How well a word matches: 0 at the start of the title (or of a file's name), 1 at the start of
 *  a word in it, 2 inside a word, 3 in the detail or the text only; null when it doesn't. */
function rank(item: Item, word: string): number | null {
  const title = item.title.toLowerCase();
  const start = item.group === "Files" ? title.lastIndexOf("/") + 1 : 0;
  if (title.startsWith(word, start)) return 0;
  let at = title.indexOf(word);
  if (at === -1) return `${item.detail ?? ""}\n${item.text ?? ""}`.toLowerCase().includes(word) ? 3 : null;
  for (; at !== -1; at = title.indexOf(word, at + 1)) {
    // A new word: after a space or a sign, or a capital in the middle of a name.
    const pair = item.title.slice(Math.max(0, at - 1), at + 1);
    if (at === 0 || /^[^\p{L}\p{N}]|^\p{Ll}\p{Lu}/u.test(pair)) return 1;
  }
  return 2;
}

/** The items that hold every word typed, by group, the best first; equal ones keep their order,
 *  but a shorter path comes first. A leading `>` keeps only the commands, all of them. With
 *  nothing typed: the first chats and commands. */
export function search(
  items: readonly Item[],
  query: string,
): { group: Group; items: Item[] }[] {
  const text = query.trimStart();
  const commandsOnly = text.startsWith(">");
  const words = (commandsOnly ? text.slice(1) : text).toLowerCase().split(/\s+/).filter(Boolean);
  const groups: readonly Group[] = commandsOnly
    ? ["Commands"]
    : words.length === 0
      ? ["Chats", "Commands"]
      : GROUPS;

  return groups.flatMap((group) => {
    const matches: { item: Item; score: number }[] = [];
    for (const item of items) {
      if (item.group !== group) continue;
      let score = 0;
      const all = words.every((word) => {
        const each = rank(item, word);
        score += each ?? 0;
        return each !== null;
      });
      if (all) matches.push({ item, score });
    }
    matches.sort(
      (a, b) =>
        a.score - b.score ||
        (group === "Files" ? a.item.title.length - b.item.title.length : 0),
    );
    const shown = commandsOnly ? matches : matches.slice(0, PER_GROUP);
    return shown.length === 0 ? [] : [{ group, items: shown.map(({ item }) => item) }];
  });
}
