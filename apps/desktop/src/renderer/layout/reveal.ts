// How a screen shows one of the Chats view's tabs (the agent tree opening the Terminal, for
// one): the Shell provides it over its saved layout.

import { createContext, useContext } from "react";

import type { TabId } from "./model";

export const RevealContext = createContext<(id: TabId) => void>(() => {});

export const useReveal = (): ((id: TabId) => void) => useContext(RevealContext);
