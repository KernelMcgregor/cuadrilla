// The palette's shortcut: ⌘ on a Mac, Ctrl elsewhere. On a Mac, Ctrl+K stays the text fields'
// and the terminal's own.

const mac = () => /^Mac/.test(navigator.platform);

/** A shortcut as it is shown: ⌘K, or Ctrl+K. */
export const shortcut = (key: string) => (mac() ? `⌘${key}` : `Ctrl+${key}`);

/** Whether the event is ⌘K (Ctrl+K), and no other shortcut with a K. */
export const isPaletteKey = (event: KeyboardEvent) =>
  event.key.toLowerCase() === "k" &&
  (mac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
  !event.shiftKey &&
  !event.altKey;
