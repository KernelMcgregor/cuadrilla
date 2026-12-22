// The open chat for a tab rendered on its own: the selected agent's, as the Shell gives it.

import type { ReactNode } from "react";

import { OpenChatContext, useSelectedChat } from "../../src/renderer/chats/open";
import { useLiveState } from "../../src/renderer/tasks/useLiveState";

function InChat({ children }: { children: ReactNode }) {
  const { state } = useLiveState();
  return (
    <OpenChatContext.Provider value={useSelectedChat(state)}>{children}</OpenChatContext.Provider>
  );
}

export const inChat = (tab: ReactNode) => <InChat>{tab}</InChat>;
