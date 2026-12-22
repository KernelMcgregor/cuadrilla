// Attachments offered to an agent's composer from another panel: an element selected in the
// Preview panel, say. They wait here until a composer that takes them shows: the one of the
// agent's chat, which writes to its lead.

import type { Attachment } from "./attachments";

const waiting = new Map<string, Attachment[]>();
const listeners = new Set<(agentId: string) => void>();

/** Adds an attachment to the agent's next message. */
export function offerAttachment(agentId: string, attachment: Attachment): void {
  waiting.set(agentId, [...(waiting.get(agentId) ?? []), attachment]);
  for (const listener of listeners) listener(agentId);
}

/** The attachments offered to the agent, which are then no longer waiting. */
export function takeOffered(agentId: string): Attachment[] {
  const offered = waiting.get(agentId) ?? [];
  waiting.delete(agentId);
  return offered;
}

export function onOffered(listener: (agentId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
