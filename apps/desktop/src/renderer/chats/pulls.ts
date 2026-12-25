// The open pull requests of the folder by their branch, for what a chat's row and its review say
// of its own. The main process keeps them for a minute (src/main/forge.ts), so asking is cheap.

import { useEffect, useState } from "react";

import { useChatChanges } from "./api";
import type { ListedChat } from "./list";

const NONE: ReadonlyMap<string, number> = new Map();

/** The chat's open pull requests, from `useBranchPulls`: of its branch, or of the one in each
 *  repository it changed. */
export function pullsOf(
  chat: ListedChat,
  pulls: ReadonlyMap<string, number>,
): { number: number; repo?: string }[] {
  if (!chat.repos?.length) {
    const number = pulls.get(chat.branch ?? "");
    return number === undefined ? [] : [{ number }];
  }
  return chat.repos.flatMap(({ name, branch }) => {
    const number = pulls.get(`${name}/${branch}`);
    return number === undefined ? [] : [{ number, repo: name }];
  });
}

/** Each branch's pull request number, under `<repository>/<branch>` for the repositories `repos`
 *  of a folder that holds several; empty without a remote, or when they can't be read: the Pull
 *  request tab says why. `key`: read again when it changes. */
export function useBranchPulls(
  project: string | null,
  key: string,
  repos: readonly string[] = [],
): ReadonlyMap<string, number> {
  const [read, setRead] = useState<{ project: string; pulls: ReadonlyMap<string, number> } | null>(
    null,
  );
  const changes = useChatChanges();
  const names = repos.join("/"); // a directory's name has none
  useEffect(() => {
    if (project === null) return;
    let current = true;
    const read = async (repo?: string): Promise<[string, number][]> => {
      const result = await window.openfleet.git.pulls(project, repo);
      if (!result.ok) return [];
      const under = repo === undefined ? "" : `${repo}/`;
      return result.pulls.map((pull) => [under + pull.branch, pull.number]);
    };
    const each = names === "" ? [undefined] : names.split("/");
    const ask = () =>
      Promise.all(each.map(read)).then(
        (found) => current && setRead({ project, pulls: new Map(found.flat()) }),
        () => {}, // what is shown stays
      );
    void ask();
    const stop = window.openfleet.git.onPullsChanged(() => void ask());
    return () => {
      current = false;
      stop();
    };
  }, [project, key, changes, names]);
  return read !== null && read.project === project ? read.pulls : NONE;
}
