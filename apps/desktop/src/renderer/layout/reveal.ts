// How a panel's screen shows another panel (the agent tree opening the Terminal, for one): the
// Shell provides it over its saved layout.

import { createContext, useContext } from "react";

import type { PanelId } from "./model";

export const RevealContext = createContext<(id: PanelId) => void>(() => {});

export const useReveal = (): ((id: PanelId) => void) => useContext(RevealContext);
