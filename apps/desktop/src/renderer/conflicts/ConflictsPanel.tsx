// The Conflicts tab: those of the open chat's worktrees, there while a merge is unfinished in one.

import { useOpenChat } from "../chats/open";
import { Empty } from "../design/Empty";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";
import { useLiveState } from "../tasks/useLiveState";
import { useConflicts } from "./conflicts";
import { ConflictsView } from "./ConflictsView";

export function ConflictsPanel() {
  const chat = useOpenChat();
  const { state } = useLiveState();
  const { unfinished, resolution } = useConflicts();
  const reveal = useReveal();
  if (chat === null || unfinished.length === 0) return <Empty icon="merge">Nothing is in conflict.</Empty>;
  return (
    <ConflictsView
      key={chat.id}
      all={unfinished}
      state={state}
      project={chat.project}
      chat={chat.id}
      resolution={resolution}
      working={chat.team.some((agent) => agent.status === "running")}
      onAgent={(agent) => {
        selectAgent(agent);
        reveal("chat");
      }}
    />
  );
}
