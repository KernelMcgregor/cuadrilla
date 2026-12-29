// A chat in review: the bar over its conversation that says so, with the two things to do, and
// under the lead's last reply where the work can be looked at.

import { useContext, type ReactNode } from "react";

import { useChatActions } from "../chats/actions";
import type { ListedChat } from "../chats/list";
import { Button } from "../design/Button";
import { Counts } from "../design/Counts";
import type { TabId } from "../layout/model";
import { Face, type Who } from "./Lines";
import { ShortenContext } from "./paths";
import type { Changed } from "./Progress";
import { clock, longAgo } from "./words";

export function ReviewBar({
  chat,
  project,
  pulls,
  onAsk,
}: {
  chat: ListedChat;
  project: string;
  /** Its open pull requests, each with its repository in a folder of several. */
  pulls: readonly { number: number; repo?: string }[];
  /** You want something changed: to the composer. */
  onAsk(): void;
}) {
  const shorten = useContext(ShortenContext);
  const { act, failed, dialog } = useChatActions(project);
  return (
    <section className="review-bar" aria-label="In review">
      <span className="ui-dot" data-tone="review" />
      <p>
        <strong>In review.</strong> {happened(chat)}
        {pulls.length > 0 &&
          ` and ${pulls
            .map(({ number, repo }) => (repo ? `PR #${number} in ${repo}` : `PR #${number}`))
            .join(" and ")} ${pulls.length === 1 ? "is" : "are"} open`}
        . The chat stays here until you mark it done.
      </p>
      {failed !== null && (
        <p className="error" role="alert">
          {shorten(failed.text)}
        </p>
      )}
      <Button onClick={onAsk}>Ask for changes</Button>
      <Button variant="primary" onClick={() => void act(chat, "done")}>
        Mark done
      </Button>
      {dialog}
    </section>
  );
}

/** How the agents' work ended, and when. */
function happened(chat: ListedChat): string {
  const when = longAgo(chat.last_activity);
  const what =
    chat.lead?.status === "failed"
      ? "The lead's last turn failed"
      : chat.lead?.status === "stopped"
        ? "The lead was stopped"
        : (chat.agents ?? 1) > 1
          ? "The agents finished"
          : "The agent finished";
  return when === "" ? what : `${what} ${when}`;
}

/** Where to look at the work: only the tabs that have something of it. */
export function LookAt({ tabs, onShow }: { tabs: readonly TabId[]; onShow(tab: TabId): void }) {
  const words: [TabId, string][] = [
    ["pr", "Open pull request"],
    ["changes", "Show changes"],
    ["preview", "Open preview"],
  ];
  const shown = words.filter(([tab]) => tabs.includes(tab));
  if (shown.length === 0) return null;
  return (
    <div className="look-at">
      {shown.map(([tab, text]) => (
        <Button key={tab} onClick={() => onShow(tab)}>
          {text}
        </Button>
      ))}
    </div>
  );
}

/** The conversation's last line: who finished, and what came of it. */
export function Finished({
  chat,
  who,
  changed,
}: {
  chat: ListedChat;
  who: Who;
  changed: Changed | null;
}): ReactNode {
  if (chat.lead?.status === "failed" || chat.lead?.status === "stopped") return null;
  const agents = chat.agents ?? 1;
  return (
    <li className="line quiet finished">
      <Face who={who} id={chat.id} size="line" />
      <span className="body">
        {who.name(chat.id)} finished
        {agents > 1 && ` · ${agents} agents finished`}
        {changed !== null && (
          <>
            {` · ${changed.files} ${changed.files === 1 ? "file" : "files"} `}
            <Counts added={changed.added} removed={changed.removed} />
          </>
        )}
      </span>
      {chat.last_activity && <time>{clock(chat.last_activity)}</time>}
    </li>
  );
}
