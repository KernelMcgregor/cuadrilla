// The titles of the chats that work on an issue, archived and snoozed ones too. The chat list has
// them only once it was open, so they are read here.

import { useEffect, useState } from "react";

import type { IssueLink } from "../../main/trackers";
import { readChats, useChatChanges } from "../chats/api";
import { useLiveState } from "../tasks/useLiveState";

const NONE: ReadonlyMap<string, string> = new Map();

/** By chat id. Read again when a link, a chat or the service's run changes. */
export function useChatTitles(
  project: string | undefined,
  links: readonly IssueLink[],
): ReadonlyMap<string, string> {
  const { starts } = useLiveState();
  const changes = useChatChanges();
  const [titles, setTitles] = useState(NONE);
  const linked = [...new Set(links.map((link) => link.chat))].sort().join();
  useEffect(() => {
    if (project === undefined || linked === "") return setTitles(NONE);
    let current = true;
    // One list that can't be read leaves the others' titles.
    const quiet = (which?: "snoozed" | "archived") => readChats(project, which).catch(() => []);
    void Promise.all([quiet(), quiet("snoozed"), quiet("archived")]).then((lists) => {
      if (current) setTitles(new Map(lists.flat().map((chat) => [chat.id, chat.title])));
    });
    return () => {
      current = false;
    };
  }, [project, linked, starts, changes]);
  return titles;
}
