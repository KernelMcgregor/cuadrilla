// The pane beside the conversation where there is room for it (docs/design/50): the agent picked in
// the team, with its result and its edits, or a file, with every edit of it in the chat.

import { useContext, type ReactNode } from "react";

import { Badge } from "../design/Badge";
import { Button, IconButton } from "../design/Button";
import { Icon } from "../design/Icon";
import { Outcome } from "../team/AgentDetail";
import type { AgentWork } from "../team/work";
import { Face, LineItem, LiveLine, type InRepos, type Who } from "./Lines";
import { ShortenContext } from "./paths";
import type { Doing, RecordEntry } from "./record";
import { written } from "../changes/changes";

/** What the pane is about. */
export type Detail = { agent: string } | { file: string; by: string };

export function DetailPane({
  detail,
  who,
  team,
  doing,
  entries,
  repos,
  onChanges,
  onCommit,
  onClose,
}: {
  detail: Detail;
  who: Who;
  /** What each agent did; undefined until it is read, null when it can't be. */
  team: ReadonlyMap<string, AgentWork> | null | undefined;
  /** What the agent does right now. */
  doing: Doing | null;
  /** The chat's record, as far as it is read. */
  entries: readonly RecordEntry[];
  repos: InRepos;
  /** Shows a file in the Changes tab. */
  onChanges?(path: string, agentId: string): void;
  onCommit?(hash: string, agentId: string): void;
  onClose(): void;
}) {
  const shorten = useContext(ShortenContext);
  const edits = entries.filter(
    (entry) =>
      entry.kind === "edit" &&
      ("agent" in detail
        ? entry.agent_id === detail.agent
        : (entry.edits ?? []).some(({ path }) => path === detail.file)),
  );
  // A file is about its lines; an agent, about its first edit, with the others folded.
  const lines = (
    <ol className="pane-edits">
      {edits.map((entry, n) => (
        <LineItem
          key={entry.id}
          line={{ type: "edit", key: String(entry.id), entry }}
          who={who}
          live={[]}
          unfolded={n === 0 || "file" in detail}
          repos={repos}
          onChanges={onChanges}
        />
      ))}
    </ol>
  );

  if ("file" in detail) {
    const name = shorten(written(detail.file, repos));
    return (
      <Pane
        label={name}
        onClose={onClose}
        head={
          <>
            <Icon name="page" />
            <h3 title={name}>
              <code>{name}</code>
            </h3>
            {onChanges && (
              <Button onClick={() => onChanges(detail.file, detail.by)}>Open in Changes</Button>
            )}
          </>
        }
      >
        {lines}
      </Pane>
    );
  }

  const { agent } = detail;
  const name = who.name(agent);
  const job = who.job(agent);
  const work = team?.get(agent) ?? null;
  const bare = !work?.result && doing === null && edits.length === 0;
  return (
    <Pane
      label={name}
      onClose={onClose}
      head={
        <>
          <Face who={who} id={agent} size="lg" />
          <h3 title={name}>{name}</h3>
          {job !== null && <Badge>{job.role}</Badge>}
        </>
      }
    >
      {doing !== null && (
        <ol className="pane-edits">
          <LiveLine doing={doing} who={who} repos={repos} />
        </ol>
      )}
      <Outcome work={work} onCommit={onCommit && ((hash) => onCommit(hash, agent))} />
      {lines}
      {bare && (
        <p className="placeholder">
          {team === undefined
            ? "Reading what it did…"
            : team === null
              ? "What it did could not be read."
              : "It has no result and no edits yet."}
        </p>
      )}
    </Pane>
  );
}

function Pane({
  label,
  head,
  onClose,
  children,
}: {
  label: string;
  head: ReactNode;
  onClose(): void;
  children: ReactNode;
}) {
  return (
    <aside className="detail-pane" aria-label={`Details: ${label}`}>
      <header>
        {head}
        <IconButton icon="close" label={`Close ${label}`} onClick={onClose} />
      </header>
      <div className="detail-body" key={label}>
        {children}
      </div>
    </aside>
  );
}
