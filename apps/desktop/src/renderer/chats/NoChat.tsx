// A tab of the Chats view while no chat is open: what it would show, and New chat.

import type { ReactNode } from "react";

import { Button } from "../design/Button";
import { Empty } from "../design/Empty";
import { useLiveState } from "../tasks/useLiveState";
import { openNewChat } from "./newChatStore";

/** Without `children`, the Chat tab's own line. */
export function NoChat({ children }: { children?: ReactNode }) {
  const { state, running } = useLiveState();
  const project = state?.projects[0]?.name;
  return (
    <Empty
      icon="chats"
      action={
        <Button
          variant="primary"
          disabled={!running || project === undefined}
          onClick={() => openNewChat()}
        >
          Start a chat
        </Button>
      }
    >
      {children ?? `Chats you start in ${project ?? "this folder"} show here.`}
    </Empty>
  );
}
