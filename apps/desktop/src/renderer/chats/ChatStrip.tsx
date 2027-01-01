// The chats folded to a strip on a small window (docs/design/49): New chat, a dot for each chat in
// the list's order, and at the foot the button that opens the list over the content.

import { Dot } from "../design/Badge";
import { IconButton } from "../design/Button";
import { opensOver } from "../layout/width";
import { groupChats, stateOf, type ListedChat } from "./list";

export function ChatStrip({
  chats,
  openId,
  listed,
  disabled,
  onNew,
  onOpen,
  onList,
}: {
  chats: readonly ListedChat[];
  /** The chat that shows; null: none, or New chat. */
  openId: string | null;
  /** The list is open over the content. */
  listed: boolean;
  /** The service can't start a chat now. */
  disabled: boolean;
  onNew(): void;
  onOpen(chat: ListedChat): void;
  onList(): void;
}) {
  const shown = groupChats(chats.filter((chat) => !chat.archived && !chat.snoozed_until));
  return (
    <nav className="chat-strip" aria-label="Chats, folded">
      <IconButton
        className="strip-new"
        icon="add"
        label="New chat"
        disabled={disabled}
        onClick={onNew}
      />
      <div className="strip-chats">
        {shown
          .flatMap((group) => group.chats)
          .map((chat) => {
            const { label, dot } = stateOf(chat);
            const said = `${chat.title}, ${label}`;
            return (
              <button
                key={chat.id}
                type="button"
                title={said}
                aria-label={said}
                aria-current={chat.id === openId ? "page" : undefined}
                onClick={() => onOpen(chat)}
              >
                <Dot pulses tone={dot} />
              </button>
            );
          })}
      </div>
      <IconButton
        icon={listed ? "back" : "collapsed"}
        label={listed ? "Fold the chats" : "Show the chats"}
        aria-expanded={listed}
        {...opensOver("chats")}
        onClick={onList}
      />
    </nav>
  );
}
