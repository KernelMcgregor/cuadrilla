// Opens the Inbox from elsewhere in the window: a chat's banner whose next step is an answer there.

const listeners = new Set<() => void>();

export function openInbox(): void {
  for (const listener of listeners) listener();
}

export function onOpenInbox(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
