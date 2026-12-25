// The workflow canvas measures itself and its nodes with a ResizeObserver, which jsdom has not.
// Import it for its effect.

class NoResize {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= NoResize as unknown as typeof ResizeObserver;
