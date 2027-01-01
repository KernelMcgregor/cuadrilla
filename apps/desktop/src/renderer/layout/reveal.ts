// How a screen shows one of the Chats view's tabs (an agent's menu opening the Terminal,
// for one): the Shell provides it over its saved layout.

import { createContext, useContext } from "react";

import type { SectionTitle } from "../settings/SettingsDialog";
import type { Place } from "../source/runs";
import type { TabId } from "./model";

export const RevealContext = createContext<(id: TabId) => void>(() => {});

export const useReveal = (): ((id: TabId) => void) => useContext(RevealContext);

/** Shows the Preview of the open chat, or of `chatId`, which it opens; its tab may not show yet:
 *  nothing runs before you try it. */
export const TryContext = createContext<(chatId?: string) => void>(() => {});

export const useTry = (): ((chatId?: string) => void) => useContext(TryContext);

/** Shows a workflow in its editor. */
export const OpenWorkflowContext = createContext<(name: string) => void>(() => {});

export const useOpenWorkflow = (): ((name: string) => void) => useContext(OpenWorkflowContext);

/** Shows a commit in Source control's graph, of `repo` in a folder of several repositories. */
export const OpenCommitContext = createContext<(hash: string, repo?: string) => void>(() => {});

export const useOpenCommit = (): ((hash: string, repo?: string) => void) =>
  useContext(OpenCommitContext);

/** Shows the conflicts of a chat's worktree in its tab, or of your checkout in Source control. */
export const ShowConflictsContext = createContext<(place: Place) => void>(() => {});

export const useShowConflicts = (): ((place: Place) => void) => useContext(ShowConflictsContext);

/** Opens Settings at a section. */
export const OpenSettingsContext = createContext<(section: SectionTitle) => void>(() => {});

export const useOpenSettings = (): ((section: SectionTitle) => void) =>
  useContext(OpenSettingsContext);
