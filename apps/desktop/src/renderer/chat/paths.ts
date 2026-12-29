// How a path is written wherever a view shows one: a file of an agent's worktree from the
// worktree's top, the worktree itself as its project's name, the home folder as `~`, and nothing
// of the folder cuadrilla keeps its state in. The details of a command hold it as it ran.

import { createContext, useMemo } from "react";

import type { LiveState } from "../tasks/state";

/** Writes the paths in a text short. */
export type Shorten = (text: string) => string;

export interface Places {
  /** The home folder; null when none of the known paths is in one. */
  home: string | null;
  /** The folders cuadrilla keeps its state in, the agents' worktrees among it. */
  states: readonly string[];
}

/** What cuadrilla's own folder is called. */
const OWN = "cuadrilla";

/** The places, from the paths the live state has. The home is one of theirs and not just any
 *  `/home/<name>`, which in a text may as well be a page of a site. */
export function placesOf(state: LiveState | null): Places {
  const states = new Set<string>();
  let home: string | null = null;
  for (const { name, path, agents } of state?.projects ?? []) {
    for (const known of [path, ...agents.map((agent) => agent.cwd)]) {
      home ??= /^\/(?:Users|home)\/[^/]+/.exec(known ?? "")?.[0] ?? null;
      const at = known?.lastIndexOf(`/worktrees/${name}/`) ?? -1;
      if (at > 0 && known !== path) states.add(known.slice(0, at));
    }
  }
  if (home !== null) states.add(`${home}/.orchestrator`);
  return { home, states: [...states] };
}

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The name of a folder ends here. */
const END = "(?![\\w-]|\\.\\w)";
/** The name of a file starts here, `$id.tsx` or `+page.svelte` too, and not a sentence's end. */
const FILE = "(?!\\.(?:\\s|$))[^\\s/)\\]}>\"'`,;:!?]";
const NAME = "[\\w-]+(?:\\.[\\w-]+)*";

export function shortener({ home, states }: Places): Shorten {
  const inHome = home === null ? null : new RegExp(literal(home) + END, "g");
  const folders = states.map((folder) =>
    home !== null && folder.startsWith(`${home}/`)
      ? `(?:~|\\$HOME|\\$\\{HOME\\})${literal(folder.slice(home.length))}`
      : literal(folder),
  );
  const own = folders.length === 0 ? null : `(?:${folders.join("|")})`;
  const inWorktree =
    own && new RegExp(`${own}/worktrees/(${NAME})/${NAME}(?:/(?=${FILE})|${END})`, "g");
  const inOwn = own && new RegExp(own + END, "g");
  return (text) => {
    let out = inHome ? text.replace(inHome, "~") : text;
    if (inWorktree) {
      out = out.replace(inWorktree, (found, project: string) => (found.endsWith("/") ? "" : project));
    }
    return inOwn ? out.replace(inOwn, OWN) : out;
  };
}

/** The shortener for the live state: the same one while the places are the same. */
export function useShortener(state: LiveState | null): Shorten {
  const key = JSON.stringify(placesOf(state));
  return useMemo(() => shortener(JSON.parse(key) as Places), [key]);
}

/** For what is drawn inside a view that has the live state. */
export const ShortenContext = createContext<Shorten>((text) => text);
