// The chats each window follows: the Chat tab asks for its chat's pushes (`AgentdClient.chat`)
// under a number of its own, since a window can show several chats, or one chat twice. A watch
// ends when the tab ends it, and with its page: a closed or reloaded window ends nothing itself.

import type { IpcMain, WebContents } from "electron";

import type { ChatPush } from "./agentd";

type Follow = (chatId: string, onPush: (push: ChatPush) => void) => () => void;

export function serveChatWatches(ipc: Pick<IpcMain, "on">, follow: Follow): void {
  const watches = new Map<number, Map<number, () => void>>(); // by window, then by watch

  function watchesOf(sender: WebContents): Map<number, () => void> {
    const known = watches.get(sender.id);
    if (known !== undefined) return known;
    const own = new Map<number, () => void>();
    watches.set(sender.id, own);
    const stopAll = () => {
      for (const stop of own.values()) stop();
      own.clear();
    };
    sender.on("did-navigate", stopAll);
    sender.once("destroyed", () => {
      stopAll();
      watches.delete(sender.id);
    });
    return own;
  }

  ipc.on("agentd:watch-chat", (event, watch: unknown, chatId: unknown) => {
    if (typeof watch !== "number" || typeof chatId !== "string") return;
    const sender = event.sender;
    const own = watchesOf(sender);
    own.get(watch)?.();
    own.delete(watch);
    try {
      const stop = follow(chatId, (push) => {
        if (!sender.isDestroyed()) sender.send("agentd:chat", watch, push);
      });
      own.set(watch, stop);
    } catch {
      // not a chat's id: nothing to watch
    }
  });
  ipc.on("agentd:unwatch-chat", (event, watch: unknown) => {
    if (typeof watch !== "number") return;
    const own = watches.get(event.sender.id);
    own?.get(watch)?.();
    own?.delete(watch);
  });
}
