// The palette's shortcut: ⌘ on a Mac, Ctrl elsewhere. On a Mac, Ctrl+K stays the text fields'
// and the terminal's own.

export const mac = () => /^Mac/.test(navigator.platform);

/** A shortcut as it is shown: ⌘K, or Ctrl+K. */
export const shortcut = (key: string) => (mac() ? `⌘${key}` : `Ctrl+${key}`);

/** Whether the event is ⌘ (Ctrl) with the key, and no other shortcut with it. */
const isCommandKey = (event: KeyboardEvent, key: string) =>
  event.key.toLowerCase() === key &&
  (mac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
  !event.shiftKey &&
  !event.altKey;

/** ⌘K (Ctrl+K). */
export const isPaletteKey = (event: KeyboardEvent) => isCommandKey(event, "k");

/** ⌘N (Ctrl+N): New chat. */
export const isNewChatKey = (event: KeyboardEvent) => isCommandKey(event, "n");

/** ⌘, (Ctrl+,): Settings. */
export const isSettingsKey = (event: KeyboardEvent) => isCommandKey(event, ",");

/** ⌃` as it is shown. */
export const TERMINAL_KEYS = () => (mac() ? "⌃`" : "Ctrl+`");

/** ⌃`, on every system as in VS Code: the Terminal tab, and back. */
export const isTerminalKey = (event: KeyboardEvent) =>
  (event.key === "`" || event.code === "Backquote") &&
  event.ctrlKey &&
  !event.metaKey &&
  !event.shiftKey &&
  !event.altKey;
