// The lines of a conversation (record.ts `lines`): your messages on the right, agents' replies on
// the left, an edit as a card with its changed lines, a batch of commands folded to one line, what
// an agent does right now, and quiet lines for team messages and other tool uses.

import { useContext, useState, type ReactNode } from "react";

import { splitDiff, type DiffLine } from "../../main/diff";
import { repoOf, written } from "../changes/changes";
import { Avatar } from "../design/Avatar";
import { Badge, Dot } from "../design/Badge";
import { Button } from "../design/Button";
import { Counts } from "../design/Counts";
import { Icon } from "../design/Icon";
import { isMarkdownFile, Markdown } from "../design/Markdown";
import type { Job } from "../team/team";
import { ShortenContext } from "./paths";
import {
  base,
  batchText,
  counts,
  isOpen,
  outcome,
  type Doing,
  type EditFile,
  type Line,
  type RecordEntry,
} from "./record";
import { ResultCard } from "./ResultCard";
import { fileRead, toolsUsed } from "./tools";
import { clock, short } from "./words";

/** The chat's agents, as its lines show them. */
export interface Who {
  name(id: string): string;
  /** Its colour (team.ts, `looks`). */
  look(id: string): number;
  /** Its role and what it is for; null when not said. */
  job(id: string): Job | null;
}

/** The repositories the chat works in, in a folder of several: a file is written with its own. */
export type InRepos = readonly { name: string }[];
const ONE: InRepos = [];

export function Face({ who, id, size }: { who: Who; id: string; size: "line" | "head" | "md" | "lg" }) {
  return <Avatar name={who.name(id)} look={who.look(id)} size={size} />;
}

export function LineItem({
  line,
  who,
  live,
  unfolded = false,
  inTurn = false,
  repos = ONE,
  onTeam,
  onChanges,
  onCommit,
  children,
}: {
  line: Line;
  who: Who;
  /** In its agent's turn (TurnItem.tsx), whose head says who it is. */
  inTurn?: boolean;
  /** What the working agents do right now, for the live lines. */
  live: readonly Doing[];
  /** Edits show their changed lines at once: one agent's conversation is about them. */
  unfolded?: boolean;
  repos?: InRepos;
  /** Shows the Team tab, for a chat that has one. */
  onTeam?(): void;
  /** Shows a file the agent edited in the Changes tab. */
  onChanges?(path: string, agentId: string): void;
  /** Shows a commit an agent made in the graph; none in a folder without Git. */
  onCommit?(hash: string, agentId: string): void;
  /** Under a reply. */
  children?: ReactNode;
}) {
  const shorten = useContext(ShortenContext);
  switch (line.type) {
    case "message":
      return (
        <li className="line you" aria-label="You" title={clock(line.entry.ts)}>
          <div className="body">{shorten(line.entry.text)}</div>
        </li>
      );
    case "reply": {
      const { agent_id: id, answer } = line.entry;
      const text = answer === null ? line.entry.text : answer.said;
      const job = who.job(id);
      return (
        <li className="line agent" aria-label={who.name(id)}>
          {!inTurn && <Face who={who} id={id} size="lg" />}
          <div className="reply">
            {!inTurn && (
              <p className="who">
                <strong>{who.name(id)}</strong> {job !== null && <Badge>{job.role}</Badge>}{" "}
                <time>{clock(line.entry.ts)}</time>
              </p>
            )}
            {!inTurn && job !== null && <p className="purpose">{shorten(job.purpose)}</p>}
            {text !== "" && <Markdown text={text} shorten={shorten} />}
            {answer !== null && (
              <ResultCard
                data={answer.data}
                onCommit={onCommit && ((hash) => onCommit(hash, id))}
              />
            )}
            {children}
          </div>
        </li>
      );
    }
    case "brief":
      return (
        <li className="line brief">
          <p className="when">
            Brief from {the(who.name(line.entry.author))} · {clock(line.entry.ts)}
          </p>
          <Markdown text={line.entry.text} shorten={shorten} />
        </li>
      );
    case "edit":
      return (
        <EditCard
          entry={line.entry}
          who={who}
          open={unfolded}
          repos={repos}
          onChanges={onChanges}
        />
      );
    case "commands":
      return <Commands entry={line.entry} who={who} repos={repos} />;
    case "team":
      return <Team entries={line.entries} who={who} onTeam={onTeam} />;
    case "tools":
      return <Tools entries={line.entries} who={who} inTurn={inTurn} />;
    case "live": {
      const doing = live.find((each) => each.agentId === line.agentId);
      return doing ? <LiveLine doing={doing} who={who} repos={repos} inTurn={inTurn} /> : null;
    }
    case "note": {
      const said = shorten(line.entry.text);
      // What cuadrilla tells an agent, such as what to review, is long: its first words say it.
      if (line.entry.kind === "notification" && said.length > NOTE_CHARS) {
        return <LongNote text={said} at={line.entry.ts} />;
      }
      return (
        <li className={`line note ${line.entry.kind}`}>
          <div className="body">
            {line.entry.kind === "error" && "Failed: "}
            {said}
          </div>
          <time>{clock(line.entry.ts)}</time>
        </li>
      );
    }
  }
}

const NOTE_CHARS = 160;

function LongNote({ text, at }: { text: string; at: string }) {
  const [whole, setWhole] = useState(false);
  return (
    <li className="line note notification">
      <div className="body">
        {whole ? text : short(text, NOTE_CHARS)}{" "}
        <Button variant="link" aria-expanded={whole} onClick={() => setWhole(!whole)}>
          {whole ? "Show less" : "Show all"}
        </Button>
      </div>
      <time>{clock(at)}</time>
    </li>
  );
}

/** "the lead" in a sentence; any other agent by its name. */
export const the = (name: string) => (name === "Lead" ? "the lead" : name);

/** What these verbs are about is a file, a command or a tool; the others', plain words. */
const CODE = new Set(["editing", "running", "using"]);

/** What an agent does right now, and which step of its checklist that is; of a file in one of
 *  several repositories, where it is. */
export function LiveLine({
  doing,
  who,
  repos = ONE,
  inTurn = false,
}: {
  doing: Doing;
  who: Who;
  repos?: InRepos;
  inTurn?: boolean;
}) {
  const shorten = useContext(ShortenContext);
  const { agentId, verb, step } = doing;
  const inRepo = doing.where !== null && repoOf(doing.where, repos) !== null;
  const what = inRepo ? written(doing.where!, repos) : doing.what && shorten(doing.what);
  return (
    <li className="line live">
      <Face who={who} id={agentId} size="line" />
      <Dot pulses tone="working" />
      <span className="body">
        {!inTurn && who.name(agentId)}
        {inTurn ? (
          what === null ? (
            "Working"
          ) : verb === null ? (
            what
          ) : (
            <>
              {capital(verb)} {CODE.has(verb) ? <code>{what}</code> : what}
            </>
          )
        ) : what === null ? (
          " is working"
        ) : verb === null ? (
          `: ${what}`
        ) : (
          <>
            {" "}
            is {verb} {CODE.has(verb) ? <code>{what}</code> : what}
          </>
        )}
        {step !== null && !inRepo && !inTurn && ` · step ${step.at} of ${step.of}`}
      </span>
      <span className="when">live</span>
    </li>
  );
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Whether a fold is open: as `open` says when it shows and when that changes (a batch fails, an
 *  agent finishes); in between, as you leave it. */
export function useFold(open: boolean): [boolean, (shown: boolean) => void] {
  const [shown, setShown] = useState(open);
  const [was, setWas] = useState(open);
  if (open !== was) {
    setWas(open);
    setShown(open);
  }
  return [shown, setShown];
}

/** A line whose head folds what is under it. The whole head folds it, but a button in the head
 *  stays its own. */
function Folded({
  className,
  entry,
  label,
  named,
  open,
  head,
  end,
  children,
}: {
  className: string;
  /** The record's entry it shows, where useNewEdits (design/motion.ts) looks for it. */
  entry?: number;
  /** The line's name, for a screen reader. */
  label: string;
  /** What the fold holds. */
  named: string;
  open: boolean;
  head: ReactNode;
  /** At the end of the head, before the arrow. */
  end?: ReactNode;
  children: ReactNode;
}) {
  const [shown, setShown] = useFold(open);
  return (
    <li className={`line fold ${className}`} aria-label={label} data-entry={entry}>
      <div className="fold-head">
        {head}
        <span className="fold-end">{end}</span>
        <button
          type="button"
          className="fold-toggle"
          aria-expanded={shown}
          aria-label={named}
          onClick={() => setShown(!shown)}
        >
          <Icon name={shown ? "expanded" : "collapsed"} size="sm" />
        </button>
      </div>
      {shown && <div className="fold-body">{children}</div>}
    </li>
  );
}

function EditCard({
  entry,
  who,
  open,
  repos,
  onChanges,
}: {
  entry: RecordEntry;
  who: Who;
  open: boolean;
  repos: InRepos;
  onChanges?(path: string, agentId: string): void;
}) {
  const shorten = useContext(ShortenContext);
  const files = entry.edits ?? [];
  const total = counts(files);
  const only = files.length === 1 ? files[0] : null;
  const what = only ? base(only.path) : `${files.length} files`;
  const name = who.name(entry.agent_id);
  // A path outside the agent's worktree is absolute: no change of the chat's.
  const path = (file: EditFile) =>
    onChanges && !file.path.startsWith("/") ? (
      <button
        type="button"
        className="path"
        title="Show in Changes"
        onClick={() => onChanges(file.path, entry.agent_id)}
      >
        {written(file.path, repos)}
      </button>
    ) : (
      <span className="path">{shorten(written(file.path, repos))}</span>
    );
  return (
    <Folded
      className="edit"
      entry={entry.id}
      label={`${name} edited ${what}`}
      named={`Changed lines of ${what}`}
      open={open}
      head={
        <>
          <Face who={who} id={entry.agent_id} size="head" />
          <span className="did">{name} edited</span>
          <Icon name="page" size="sm" />
          {only ? path(only) : <span>{what}</span>}
          {total !== null && <Counts {...total} />}
        </>
      }
      end={
        <>
          {entry.ok === false && <span className="failed">failed</span>}
          <time>{isOpen(entry) ? "in progress" : clock(entry.ts)}</time>
        </>
      }
    >
      {files.map((file) => (
        <FileDiff
          key={`${file.old_path ?? ""}>${file.path}`}
          file={file}
          name={only ? null : path(file)}
        />
      ))}
    </Folded>
  );
}

const changes = ({ kind }: DiffLine) => kind === "add" || kind === "del";

/** The lines of a diff in view without scrolling. */
const IN_VIEW = 6;

const CHANGES: Record<string, string> = { add: "added", delete: "deleted", update: "" };
const SIGNS = { add: "+", del: "-", context: "", hunk: "" } as const;

function FileDiff({ file, name }: { file: EditFile; name: ReactNode }) {
  const shorten = useContext(ShortenContext);
  const change = file.old_path ? `moved from ${shorten(file.old_path)}` : (CHANGES[file.change] ?? "");
  // The service's diff starts at its first hunk; the reader wants a file around it.
  const all =
    file.diff === null ? null : (splitDiff(`diff --git a/x b/x\n${file.diff}`)[0]?.lines ?? []);
  // From the line before the first change, which the few lines in view should be about, or from
  // further up when they have room for more.
  const first = all === null ? 0 : Math.min(all.findIndex(changes) - 1, all.length - IN_VIEW);
  const lines = all?.slice(Math.max(1, first)) ?? null;
  return (
    <div className="file">
      {(name !== null || change) && (
        <p className="file-name">
          {name} {change && <span className="when">{change}</span>}
        </p>
      )}
      {lines === null ? (
        <p className="when">No changed lines to show: a binary file, a large one, or not known.</p>
      ) : (
        <pre className="diff" aria-label={`Changes to ${shorten(file.path)}`} tabIndex={0}>
          {lines.map((line, n) => (
            <span key={n} data-line={line.kind}>
              <span className="number">{line.newLine ?? line.oldLine}</span>
              <span className="sign">{SIGNS[line.kind]}</span>
              <span className="text">
                {line.kind === "hunk" ? "" : line.text}
                {"\n"}
              </span>
            </span>
          ))}
        </pre>
      )}
      {file.truncated && <p className="when">The diff is cut short here.</p>}
    </div>
  );
}

/** The one repository every command of a batch names; null: none, or several. */
function repoOfAll(commands: readonly RecordEntry[], repos: InRepos): string | null {
  const names = commands.map(({ text }) =>
    repos.filter(({ name }) => text.split(/[^\w.-]+/).includes(name)).map(({ name }) => name),
  );
  const [first] = names[0] ?? [];
  return first !== undefined && names.every((each) => each.length === 1 && each[0] === first)
    ? first
    : null;
}

function Commands({ entry, who, repos }: { entry: RecordEntry; who: Who; repos: InRepos }) {
  const commands = entry.commands ?? [];
  const result = outcome(entry);
  const repo = repoOfAll(commands, repos);
  const ran = `${commands.length} ${commands.length === 1 ? "command" : "commands"}`;
  return (
    <Folded
      className="commands"
      label={`${who.name(entry.agent_id)} ran ${ran}`}
      named={`Output of ${ran}`}
      open={entry.ok === false}
      head={
        <>
          <Icon name="prompt" size="sm" />
          <span>Ran {ran}</span>
          <span aria-hidden="true">·</span>
          <span className="last">{batchText(commands)}{repo !== null && ` · ${repo}`}</span>
        </>
      }
      end={
        result && (
          <span className="outcome" data-outcome={result}>
            {result}
          </span>
        )
      }
    >
      <ol className="runs">
        {commands.map((command) => (
          <li key={command.id} data-ok={String(command.ok)}>
            <code className="command">$ {command.text}</code>
            {command.exit_code !== null && command.exit_code !== 0 && (
              <span className="when">exit {command.exit_code}</span>
            )}
            {isOpen(command) && <span className="when">running</span>}
            {command.output && (
              <pre className="output" tabIndex={0}>
                {command.output}
              </pre>
            )}
          </li>
        ))}
      </ol>
    </Folded>
  );
}

function Team({
  entries,
  who,
  onTeam,
}: {
  entries: RecordEntry[];
  who: Who;
  onTeam?(): void;
}) {
  const ids = [
    ...new Set(entries.flatMap((each) => [each.author, each.recipient ?? ""])),
  ].filter(Boolean);
  return (
    <li className="line quiet team">
      {ids[0] !== undefined && <Face who={who} id={ids[0]} size="line" />}
      <span className="body">
        {ids.map((id, n) => (
          <span key={id}>
            {n > 0 && (n === ids.length - 1 ? " and " : ", ")}
            <strong>{who.name(id)}</strong>
          </span>
        ))}
        {` talked · ${entries.length} ${entries.length === 1 ? "message" : "messages"}`}
      </span>
      {onTeam && (
        <button type="button" className="to-team" onClick={onTeam}>
          Team <span aria-hidden="true">›</span>
        </button>
      )}
    </li>
  );
}

/** What an agent used, without its name: "Read src/a.ts and 2 more", "Used Grep, Glob". */
function used(entries: readonly RecordEntry[], shorten: (text: string) => string): string {
  const files = entries.map((each) => fileRead(each.tool, each.text));
  const read = [...new Set(files.filter((file) => file !== null))];
  if (read.length > 0 && files.every((file) => file !== null)) {
    return `Read ${shorten(read[0])}${read.length > 1 ? ` and ${read.length - 1} more` : ""}`;
  }
  const times = entries.length > 1 ? ` · ${entries.length} times` : "";
  return capital(toolsUsed(entries.map((each) => each.tool ?? each.kind))) + times;
}

function Tools({ entries, who, inTurn }: { entries: RecordEntry[]; who: Who; inTurn: boolean }) {
  const shorten = useContext(ShortenContext);
  const id = entries[0].agent_id;
  const said = `${who.name(id)} ${toolsUsed(entries.map((each) => each.tool ?? each.kind))}`;
  return (
    <Folded
      className="quiet tools"
      label={said}
      named="What it used them on"
      open={false}
      head={
        <>
          {!inTurn && <Face who={who} id={id} size="line" />}
          <span className="last">
            {inTurn ? used(entries, shorten) : said}
            {!inTurn && entries.length > 1 && ` · ${entries.length} times`}
          </span>
        </>
      }
    >
      {entries.map((each) => (
        <div key={each.id} className="use" data-ok={String(each.ok)}>
          <code title={each.text}>
            {each.tool ?? each.kind} {short(shorten(each.text), 200)}
          </code>
          {each.output && (
            <pre className="output" tabIndex={0}>
              {each.output}
            </pre>
          )}
        </div>
      ))}
    </Folded>
  );
}

/** A file's text, read when it is opened; null while it is closed. */
function useOpened(read: () => Promise<string>, markdown = true) {
  const [shown, setShown] = useState<{ text: string } | { error: string } | null>(null);
  const toggle = () => {
    if (shown !== null) return setShown(null);
    read().then(
      (text) => setShown({ text }),
      (failure: unknown) =>
        setShown({ error: failure instanceof Error ? failure.message : String(failure) }),
    );
  };
  const body =
    shown === null ? null : "error" in shown ? (
      <p className="error" role="alert">
        {shown.error}
      </p>
    ) : (
      <div className="plan-card-text">
        {markdown ? <Markdown text={shown.text} file /> : <pre>{shown.text}</pre>}
      </div>
    );
  return { open: shown !== null, toggle, body };
}

/** The file a step handed over for your approval, under the reply that brought it. */
export function FileChip({ name, read }: { name: string; read(): Promise<string> }) {
  const { open, toggle, body } = useOpened(read, isMarkdownFile(name));
  return (
    <div className="file-chip" data-open={open}>
      <Button aria-expanded={open} onClick={toggle}>
        <Icon name="document" size="sm" />
        {name}
      </Button>
      {body}
    </div>
  );
}

/** The plan you approved, under the reply that came before: what it holds, and its text. */
export function PlanCard({
  steps,
  workers,
  approved,
  read,
}: {
  steps: number;
  workers: number;
  /** Who approved it, in words. */
  approved: string;
  read(): Promise<string>;
}) {
  const { open, toggle, body } = useOpened(read);
  const parts = [
    steps > 0 && `${steps} ${steps === 1 ? "step" : "steps"}`,
    workers > 0 && `${workers} ${workers === 1 ? "worker" : "workers"}`,
  ].filter(Boolean);
  return (
    <div className="plan-card">
      <div className="plan-card-head">
        <Icon name="check" size="sm" />
        <strong>Plan</strong>
        <span>{parts.map((part) => `· ${part}`).join(" ")}</span>
        <span className="when">{approved}</span>
        <Button variant="link" aria-expanded={open} onClick={toggle}>
          {open ? "Close" : "Open"}
        </Button>
      </div>
      {body}
    </div>
  );
}
