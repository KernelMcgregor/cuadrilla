// The lines of a conversation (record.ts `lines`): your messages on the right, agents' replies on
// the left with their name, an edit as a card with its changed lines, a batch of commands folded
// to one line, and quiet lines for team messages and other tool uses.

import { useState, type ReactNode } from "react";

import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Counts } from "../design/Counts";
import {
  base,
  counts,
  isOpen,
  outcome,
  short,
  type EditFile,
  type Line,
  type RecordEntry,
} from "./record";

/** The time of day here of the service's timestamp, which is in UTC. */
export function clock(ts: string): string {
  const at = new Date(ts);
  return Number.isNaN(at.getTime())
    ? ""
    : at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

export function LineItem({
  line,
  nameOf,
  fresh,
  onTeam,
  onChanges,
}: {
  line: Line;
  nameOf: (id: string) => string;
  /** The newest edit card opens: you see what changed, then it folds once you've read it. */
  fresh: boolean;
  /** Shows the Team tab, for a chat that has one. */
  onTeam?(): void;
  /** Shows a file the agent edited in the Changes tab. */
  onChanges?(path: string, agentId: string): void;
}) {
  switch (line.type) {
    case "message":
      return (
        <li className="line you" aria-label="You">
          <span className="when">You · {clock(line.entry.ts)}</span>
          <div className="body">{line.entry.text}</div>
        </li>
      );
    case "reply":
      return (
        <li className="line agent" aria-label={nameOf(line.entry.agent_id)}>
          <span className="who">
            <span className="avatar" aria-hidden="true">
              {nameOf(line.entry.agent_id).slice(0, 1).toUpperCase()}
            </span>
            {nameOf(line.entry.agent_id)} · {clock(line.entry.ts)}
          </span>
          <div className="body">{line.entry.text}</div>
        </li>
      );
    case "edit":
      return (
        <EditCard entry={line.entry} nameOf={nameOf} fresh={fresh} onChanges={onChanges} />
      );
    case "commands":
      return <Commands entry={line.entry} nameOf={nameOf} />;
    case "team":
      return <Team entries={line.entries} nameOf={nameOf} onTeam={onTeam} />;
    case "tools":
      return <Tools entries={line.entries} nameOf={nameOf} />;
    case "note":
      return (
        <li className={`line note ${line.entry.kind}`}>
          <span className="when">
            {NOTES[line.entry.kind] ?? "Note"}
            {line.entry.agent_id && ` · ${nameOf(line.entry.agent_id)}`} · {clock(line.entry.ts)}
          </span>
          <div className="body">{line.entry.text}</div>
        </li>
      );
  }
}

const NOTES: Record<string, string> = {
  notification: "Notification",
  error: "Failed",
  note: "Note",
};

/** Whether a fold is open: as `open` says when it shows and when that changes (a batch fails, a
 *  newer edit comes, an agent finishes); in between, as you leave it. */
export function useFold(open: boolean): [boolean, (shown: boolean) => void] {
  const [shown, setShown] = useState(open);
  const [was, setWas] = useState(open);
  if (open !== was) {
    setWas(open);
    setShown(open);
  }
  return [shown, setShown];
}

function Folded({
  className,
  open,
  summary,
  after,
  children,
}: {
  className: string;
  open: boolean;
  summary: ReactNode;
  /** Beside the summary, also while folded: a control can't be inside it. */
  after?: ReactNode;
  children: ReactNode;
}) {
  const [shown, setShown] = useFold(open);
  return (
    <li className={`line ${className}`}>
      <details open={shown} onToggle={(event) => setShown(event.currentTarget.open)}>
        <summary>{summary}</summary>
        {children}
      </details>
      {after}
    </li>
  );
}

function EditCard({
  entry,
  nameOf,
  fresh,
  onChanges,
}: {
  entry: RecordEntry;
  nameOf: (id: string) => string;
  fresh: boolean;
  onChanges?(path: string, agentId: string): void;
}) {
  const files = entry.edits ?? [];
  // A path outside the agent's worktree is absolute: no change of the chat's.
  const inside = files.filter((file) => !file.path.startsWith("/"));
  const total = counts(files);
  const what = files.length === 1 ? base(files[0].path) : `${files.length} files`;
  return (
    <Folded
      className="edit"
      open={fresh}
      after={
        onChanges &&
        inside.length > 0 && (
          <span className="to-changes">
            {inside.map((file) => (
              <Button
                key={file.path}
                variant="link"
                onClick={() => onChanges(file.path, entry.agent_id)}
              >
                Show {inside.length > 1 && `${base(file.path)} `}in Changes
              </Button>
            ))}
          </span>
        )
      }
      summary={
        <>
          <span>
            {nameOf(entry.agent_id)} edited <code>{what}</code>
          </span>
          {total !== null && <Counts {...total} />}
          {entry.ok === false && <Badge tone="failed">Failed</Badge>}
        </>
      }
    >
      {files.map((file) => (
        <FileDiff key={`${file.old_path ?? ""}>${file.path}`} file={file} />
      ))}
    </Folded>
  );
}

const CHANGES: Record<string, string> = { add: "added", delete: "deleted", update: "" };

function FileDiff({ file }: { file: EditFile }) {
  const change = file.old_path ? `moved from ${file.old_path}` : (CHANGES[file.change] ?? "");
  return (
    <div className="file">
      <div className="path">
        <code>{file.path}</code>
        {change && <span className="note">{change}</span>}
      </div>
      {file.diff === null ? (
        <p className="note">No changed lines to show: a binary file, a large one, or not known.</p>
      ) : (
        <pre className="diff" aria-label={`Changes to ${file.path}`}>
          {file.diff.split("\n").map((text, n) => (
            <span key={n} data-line={KINDS[text[0]] ?? "context"}>
              {text}
              {"\n"}
            </span>
          ))}
        </pre>
      )}
      {file.truncated && <p className="note">The diff is cut short here.</p>}
    </div>
  );
}

const KINDS: Record<string, string> = { "+": "added", "-": "removed", "@": "hunk" };

function Commands({ entry, nameOf }: { entry: RecordEntry; nameOf: (id: string) => string }) {
  const commands = entry.commands ?? [];
  const result = outcome(entry);
  const tests = commands.filter((each) => each.kind === "test").length;
  return (
    <Folded
      className="commands"
      open={entry.ok === false}
      summary={
        <>
          <span>
            {nameOf(entry.agent_id)} ran {commands.length}{" "}
            {commands.length === 1 ? "command" : "commands"}
            {tests > 0 && ` (${tests} ${tests === 1 ? "test run" : "test runs"})`}
          </span>
          <span className="last">{commands.map((each) => short(each.text, 30)).join(", ")}</span>
          {result && <Badge tone={TONES[result]}>{result}</Badge>}
        </>
      }
    >
      <ol className="runs">
        {commands.map((command) => (
          <li key={command.id} data-ok={String(command.ok)}>
            <code className="command">$ {command.text}</code>
            {command.exit_code !== null && command.exit_code !== 0 && (
              <span className="note">exit {command.exit_code}</span>
            )}
            {isOpen(command) && <span className="note">running</span>}
            {command.output && <pre className="output">{command.output}</pre>}
          </li>
        ))}
      </ol>
    </Folded>
  );
}

const TONES = { failed: "failed", passed: "passed", running: "working" } as const;

function Team({
  entries,
  nameOf,
  onTeam,
}: {
  entries: RecordEntry[];
  nameOf: (id: string) => string;
  onTeam?(): void;
}) {
  const who = [...new Set(entries.flatMap((each) => [each.author, each.recipient ?? ""]))]
    .filter(Boolean)
    .map(nameOf);
  const people = who.length > 1 ? `${who.slice(0, -1).join(", ")} and ${who.at(-1)}` : who[0];
  return (
    <Folded
      className="quiet team"
      open={false}
      after={
        onTeam && (
          <Button variant="link" onClick={onTeam}>
            Show in Team
          </Button>
        )
      }
      summary={
        <>
          <span>
            {people} · {entries.length} {entries.length === 1 ? "message" : "messages"}
          </span>
          <span className="last">{short(entries.at(-1)?.text ?? "", 80)}</span>
        </>
      }
    >
      {entries.map((each) => (
        <div key={each.id} className="said">
          <span className="when">
            {nameOf(each.author)} to {nameOf(each.recipient ?? "")} · {clock(each.ts)}
          </span>
          <div className="body">{each.text}</div>
        </div>
      ))}
    </Folded>
  );
}

function Tools({ entries, nameOf }: { entries: RecordEntry[]; nameOf: (id: string) => string }) {
  const names = [...new Set(entries.map((each) => each.tool ?? each.kind))];
  return (
    <Folded
      className="quiet tools"
      open={false}
      summary={
        <span>
          {nameOf(entries[0].agent_id)} used {names.join(", ")}
          {entries.length > 1 && ` · ${entries.length} times`}
        </span>
      }
    >
      {entries.map((each) => (
        <div key={each.id} className="use" data-ok={String(each.ok)}>
          <code>
            {each.tool ?? each.kind} {short(each.text, 200)}
          </code>
          {each.output && <pre className="output">{each.output}</pre>}
        </div>
      ))}
    </Folded>
  );
}
