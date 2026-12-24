// An issue's detail, beside the list or the board: where and when it was opened, its title and
// description, its labels and facts, and its chat. Its status is a menu: picking another writes
// it to the source, and moves its card on the board.

import { type ReactNode, useState } from "react";

import { issueLabel } from "../../main/issueRules";
import { problem } from "../chats/api";
import { Badge } from "../design/Badge";
import { Button, IconButton } from "../design/Button";
import { Menu } from "../design/Menu";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";
import { age, isBug, type IssueRow, SOURCE_NAMES } from "./issues";

export function IssueDetail({
  row: { issue, chats },
  statuses,
  onClose,
  onStartChat,
}: {
  row: IssueRow;
  /** Those of its source. */
  statuses: string[];
  /** On the board, where nothing has to be open. */
  onClose?(): void;
  onStartChat(): void;
}) {
  const reveal = useReveal();
  const [error, setError] = useState<string | null>(null);
  const label = issueLabel(issue.key, issue.repo);
  const chat = chats.at(-1);
  const opened = age(issue.createdAt);

  function setStatus(status: string) {
    setError(null);
    window.openfleet.issues
      .setStatus(issue.source, issue.key, status, issue.repo)
      .catch((failure: unknown) => setError(problem(failure)));
  }

  const chip = (text: string, kind?: string): [string, ReactNode] => [
    text,
    <span className="issue-chip" data-kind={kind}>
      {text}
    </span>,
  ];
  const facts: [key: string, fact: ReactNode][] = [
    ...issue.labels.filter(isBug).map((name) => chip(name, "bug")),
    [
      "\0status",
      statuses.length > 0 ? (
        <Menu
          label="Status"
          text={issue.status === null ? "No status" : `Status: ${issue.status}`}
          items={statuses.map((status) => [
            status,
            () => status !== issue.status && setStatus(status),
            status === issue.status,
          ])}
        />
      ) : (
        issue.status !== null && chip(`Status: ${issue.status}`)[1]
      ),
    ],
    ...issue.labels.filter((name) => !isBug(name)).map((name) => chip(name)),
    ...(issue.milestone === null ? [] : [chip(issue.milestone)]),
    ...(issue.assignees.length === 0 ? [] : [chip(`Assigned to ${issue.assignees.join(", ")}`)]),
    ...(issue.also ?? []).map((twin) =>
      chip(`Also ${SOURCE_NAMES[twin.source]} ${issueLabel(twin.key, twin.repo)}`),
    ),
  ];

  return (
    <section className="issue-detail" aria-label={`${label} ${issue.title}`}>
      <header>
        <Badge data-source={issue.source}>{SOURCE_NAMES[issue.source]}</Badge>
        <span>
          {[label, opened && `opened ${opened}`, issue.state === "closed" && "closed"]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {onClose !== undefined && (
          <IconButton icon="close" label="Close the issue" onClick={onClose} />
        )}
      </header>
      <h3>{issue.title}</h3>
      {/* The tracker's text, shown as text: never markup. */}
      {issue.body.trim() !== "" && <div className="issue-body">{issue.body.trim()}</div>}
      <ul className="issue-facts" aria-label="Facts">
        {facts.map(([key, fact]) => fact !== false && <li key={key}>{fact}</li>)}
      </ul>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="issue-actions">
        <Button variant="primary" onClick={onStartChat}>
          Start a chat for this issue
        </Button>
        {chat !== undefined && (
          <Button
            onClick={() => {
              selectAgent(chat);
              reveal("chat");
            }}
          >
            Open chat
          </Button>
        )}
      </div>
    </section>
  );
}
