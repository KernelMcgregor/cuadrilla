// An issue's detail, beside the list or the board: where and when it was opened, its title and
// description, its labels and facts, and its chat. Its status is a menu: picking another writes
// it to the source, and moves its card on the board.

import { type ReactNode, useState } from "react";

import { issueLabel } from "../../main/issueRules";
import { problem } from "../chats/api";
import { Badge } from "../design/Badge";
import { IconButton } from "../design/Button";
import { Markdown } from "../design/Markdown";
import { Menu } from "../design/Menu";
import { age, isBug, type IssueRow, SOURCE_NAMES } from "./issues";
import { StartChat } from "./StartChat";

export function IssueDetail({
  row: { issue, chats },
  statuses,
  onClose,
}: {
  row: IssueRow;
  /** Those of its source. */
  statuses: string[];
  /** On the board, where nothing has to be open. */
  onClose?(): void;
}) {
  const [error, setError] = useState<string | null>(null);
  const label = issueLabel(issue.key, issue.repo);
  const opened = age(issue.createdAt);

  function setStatus(status: string) {
    setError(null);
    window.openfleet.issues
      .setStatus(issue.source, issue.key, status, issue.repo)
      .catch((failure: unknown) => setError(problem(failure)));
  }

  const chip = (text: string, kind?: string) => (
    <span className="issue-chip" data-kind={kind}>
      {text}
    </span>
  );
  const facts: ReactNode[] = [
    ...issue.labels.filter(isBug).map((name) => chip(name, "bug")),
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
      issue.status !== null && chip(`Status: ${issue.status}`)
    ),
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
      {issue.body.trim() !== "" && (
        <div className="issue-body">
          <Markdown text={issue.body} />
        </div>
      )}
      <ul className="issue-facts" aria-label="Facts">
        {facts.map((fact, at) => fact !== false && <li key={at}>{fact}</li>)}
      </ul>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <StartChat issue={issue} chat={chats.at(-1)} />
    </section>
  );
}
