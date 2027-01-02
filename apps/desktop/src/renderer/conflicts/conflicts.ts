// The conflicts of a chat's worktrees, or of a repository of your checkout, as the Conflicts view and
// what leads to it read them (src/main/conflicts.ts), and the agent asked to resolve a chat's
// (core/conflicts.py in services/agentd).

import { createContext, useContext } from "react";

import type { ConflictState, Operation } from "../../main/conflicts";
import type { SyncResult } from "../../main/source";
import { chatPath, chatsChanged, problem } from "../chats/api";
import type { OpenChat } from "../chats/open";
import { gitChanged } from "../source/changed";
import { usePolled } from "../source/polled";
import { at, type Place } from "../source/runs";
import type { LiveState } from "../tasks/state";

/** A repository with an unfinished merge, or files in conflict. */
export interface Unfinished {
  place: Place;
  state: ConflictState;
}

/** The agent asked to resolve them. */
export interface Resolution {
  agent: string;
  files: { repo: string | null; path: string }[];
  working: boolean;
  /** Why its turn did not end well. */
  failed: string | null;
}

export interface ChatConflicts {
  unfinished: Unfinished[];
  resolution: Resolution | null;
}

const NONE: ChatConflicts = { unfinished: [], resolution: null };

const readAll = async (places: readonly Place[]): Promise<Unfinished[]> => {
  const read = await Promise.all(places.map(async (place) => ({ place, state: await window.openfleet.git.conflicts(...at(place)) })));
  return read.flatMap(({ place, state }) => (state === null ? [] : [{ place, state }]));
};

/** Those of the open chat, in each repository of its workspace; read by the Shell alone. */
export function useReadConflicts(chat: OpenChat | null, state: LiveState | null): ChatConflicts {
  const about = chat === null || (!chat.git && chat.repos.length === 0) ? "" : chat.id;
  const read = usePolled(
    state,
    async (): Promise<{ about: string } & ChatConflicts> => {
      if (chat === null || about === "") return { about, ...NONE };
      const places = chat.git ? [{ chat: chat.id }] : chat.repos.map(({ name }) => ({ repo: name, chat: chat.id }));
      const unfinished = await readAll(places);
      const resolution = unfinished.length === 0 ? null : await readResolution(chat.project, chat.id);
      return { about, unfinished, resolution };
    },
    about,
  );
  // Not another chat's, picked since.
  return read?.about === about ? read : NONE;
}

/** Those of one place, while it shows. */
export const usePlaceConflicts = (place: Place, state: LiveState | null): Unfinished | null | undefined =>
  usePolled(state, async () => (await readAll([place]))[0] ?? null);

export async function readResolution(project: string, chat: string): Promise<Resolution | null> {
  try {
    const reply = (await window.openfleet.agentd.call("GET", `${chatPath(project, chat)}/conflicts`)) as {
      resolution?: Resolution | null;
    } | null;
    return reply?.resolution ?? null;
  } catch {
    return null; // an older service has none
  }
}

export const ConflictsContext = createContext<ChatConflicts>(NONE);
export const useConflicts = (): ChatConflicts => useContext(ConflictsContext);

export const leftIn = (all: readonly Unfinished[]): number =>
  all.reduce((sum, { state }) => sum + state.files.reduce((left, file) => left + file.left, 0), 0);

export const unresolved = (all: readonly Unfinished[]): number =>
  all.reduce((sum, { state }) => sum + state.files.filter((file) => !file.resolved).length, 0);

const WORDS: Record<Operation, [doing: string, the: string]> = {
  merge: ["Merging", "merge"],
  rebase: ["Rebasing onto", "rebase"],
  "cherry-pick": ["Picking", "cherry-pick"],
  revert: ["Reverting", "revert"],
};

/** "Merging main", for the chat's header and Source control; null: nothing is to be finished. */
export function doing(all: readonly Unfinished[]): string | null {
  const found = all.find(({ state }) => state.operation !== null)?.state;
  return found?.operation ? `${WORDS[found.operation][0]} ${found.theirs}` : null;
}

/** "merge", as its buttons name it. */
export const named = (all: readonly Unfinished[]): string => {
  const operation = all.find(({ state }) => state.operation !== null)?.state.operation;
  return operation ? WORDS[operation][1] : "merge";
};

/** Runs one of Git's steps in each place that has something to finish, and tells the service of a
 *  chat's: why one failed, or null. The others are as they were left. */
export async function endAll(
  all: readonly Unfinished[],
  how: "finishMerge" | "abortMerge",
  project: string | null,
): Promise<string | null> {
  const open = all.filter(({ state }) => state.operation !== null);
  let error: string | null = null;
  for (const { place } of open) {
    const result = await window.openfleet.git[how](...at(place)).catch(
      (failure: unknown): SyncResult => ({ ok: false, error: problem(failure) }),
    );
    if (!result.ok) {
      error = place.repo === undefined ? result.error : `${place.repo}: ${result.error}`;
      break;
    }
  }
  const chat = open[0]?.place.chat;
  if (chat !== undefined && project !== null) {
    // The chat goes on once none is left; the service sees for itself at its next turn too.
    await window.openfleet.agentd.call("POST", `${chatPath(project, chat)}/merge-over`, {}).catch(() => {});
    chatsChanged();
  }
  gitChanged();
  return error;
}
