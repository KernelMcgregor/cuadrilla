// The Issues view's list: a line per issue with its source, key, title, sub-issues, status and
// the chat that works on it.

import { issueLabel } from "../../main/issueRules";
import { Badge } from "../design/Badge";
import { Rows } from "../design/List";
import { issueId, type IssueRow, SOURCE_NAMES } from "./issues";

export function IssueList({
  rows,
  titles,
  chosen,
  onPick,
}: {
  rows: IssueRow[];
  /** The chats' titles, by id. */
  titles: ReadonlyMap<string, string>;
  chosen: IssueRow | undefined;
  onPick(row: IssueRow): void;
}) {
  return (
    <Rows className="issue-list" aria-label="Issues">
      {rows.map((row) => {
        const { issue, chats } = row;
        const chat = chats.at(-1);
        const title = chat === undefined ? undefined : titles.get(chat);
        return (
          <li key={issueId(issue)}>
            <button
              type="button"
              className="issue-row"
              aria-current={row === chosen ? "true" : undefined}
              onClick={() => onPick(row)}
            >
              <Badge data-source={issue.source}>{SOURCE_NAMES[issue.source]}</Badge>
              <span className="number">{issueLabel(issue.key, issue.repo)}</span>
              <span className="issue-title">{issue.title}</span>
              <span className="issue-meta">
                {issue.subIssues !== null && (
                  <span className="sub-issues">
                    {issue.subIssues.closed}/{issue.subIssues.total} sub-issues
                  </span>
                )}
                {issue.status !== null && <span className="issue-chip">{issue.status}</span>}
                {chat !== undefined && (
                  <span className="issue-chip" data-kind="chat" title={title}>
                    {title === undefined ? "chat" : `chat: ${title}`}
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </Rows>
  );
}
