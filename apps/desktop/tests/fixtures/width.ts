// A window of a given width, for what goes by it (renderer/layout/width.ts): jsdom's is 1024 wide,
// a small one, and lays nothing out. `whole` puts it back.

let px = 1440;
const listeners = new Set<() => void>();
const media = window.matchMedia;
const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");

export function windowOf(width: number): void {
  px = width;
  window.matchMedia = ((query: string) => ({
    get matches() {
      const most = /max-width: (\d+)px/.exec(query);
      return most !== null && px <= Number(most[1]);
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  })) as unknown as typeof window.matchMedia;
  // The views and the chats take their part of it.
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => px - 354 });
  for (const listener of listeners) listener();
}

export function whole(): void {
  listeners.clear();
  window.matchMedia = media;
  if (own) Object.defineProperty(HTMLElement.prototype, "clientWidth", own);
  else delete (HTMLElement.prototype as { clientWidth?: unknown }).clientWidth;
}
