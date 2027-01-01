// A comment of a pull request, or a thread of them, as a card: who wrote it and where, what it
// says, a suggested change as a small diff, and what you can do about it. Host text is shown as
// text, never as markup. You can reply, as yourself on the host, resolve a thread, and apply a
// suggested change to the task's worktree, uncommitted (the main process refuses while an agent
// works there or when the lines changed since the head). It can be sent to the agent that owns
// its file, else to the task's lead; what someone outside the repo's collaborators wrote asks
// for your OK first.

import { createContext, useContext, useId, useState, type ReactNode } from "react";

import type { ReviewThread } from "@openfleet/forge";

import type { PullView } from "../../main/pullView";
import { bodyParts, suggestedLines, type BodyPart } from "../../main/suggestion";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Markdown } from "../design/Markdown";
import { Dictation } from "../dictation/Dictation";
import { useDictated } from "../dictation/useDictated";
import { type Outsiders, outsidersIn } from "./review";

/** What a thread offers. */
export interface ThreadActions {
  /** Sends it to its file's owner or the lead: why it failed, or null. No function when the
   *  panel has no lead. */
  send: ((thread: ReviewThread) => Promise<string | null>) | null;
  /** The name of who that is. */
  recipient(thread: ReviewThread): string;
  /** Whether it was sent as it reads now. */
  sent(thread: ReviewThread): boolean;
  sending: boolean;
  /** Why it failed, or null once posted. */
  reply(threadId: string, body: string): Promise<string | null>;
  resolve(threadId: string): Promise<string | null>;
  /** Writes the comment's `index`th suggestion into the worktree; why not, or null. */
  apply(threadId: string, commentId: string, index: number): Promise<string | null>;
}

export const Actions = createContext<ThreadActions | null>(null);

/** What was asked about: an OK given to one text isn't one for what it became meanwhile. */
export const printOf = (threads: ReviewThread[]) =>
  JSON.stringify(threads.map((t) => [t.id, t.comments.map((c) => [c.id, c.body])]));

/** Asks for the user's OK before an agent gets what these people wrote (spec item 19). */
export function AskFirst({ people, children }: { people: Outsiders; children: ReactNode }) {
  const { logins, certain } = people;
  const names = logins.join(", ");
  const who = logins.length === 1 ? "a collaborator" : "collaborators";
  return (
    <div className="pr-ask" role="alert">
      <p>
        {certain
          ? `Written by ${names}, not ${who} on this repository.`
          : `The host doesn't say whether ${names} may work on this repository.`}{" "}
        Read it before an agent gets it.
      </p>
      <div className="pr-actions">{children}</div>
    </div>
  );
}

/** The square before a name: a person, a bot or one of your agents. */
export function Face({ name, kind }: { name: string; kind: "person" | "bot" | "agent" }) {
  const initials = /^coderabbit/i.test(name) ? "CR" : name.slice(0, 1).toUpperCase();
  return (
    <span className="pr-face" data-kind={kind} aria-hidden>
      {initials}
    </span>
  );
}

type Comment = ReviewThread["comments"][number];

const suggestionKey = (comment: Comment, block: number) =>
  JSON.stringify([comment.id, block, comment.body]);

/** `on NumberRoll.ts line 18`; the whole path is in its tooltip, and in the
 *  text when another file has that name. */
function whereOf({ position, plain }: ReviewThread, files: PullView["files"]): string {
  if (plain || position === undefined) return "on the pull request";
  const line = position.newLine ?? position.oldLine;
  const name = position.path.split("/").at(-1)!;
  // Several files of that name: the path tells which.
  const same = files.filter(({ path }) => path.split("/").at(-1) === name).length;
  const file = same > 1 ? position.path : name;
  if (line === undefined) return `on ${file}`;
  return position.startLine === undefined
    ? `on ${file} line ${line}`
    : `on ${file} lines ${position.startLine} to ${line}`;
}

export function Thread({ thread, files }: { thread: ReviewThread; files: PullView["files"] }) {
  const position = thread.position;
  const head = useId();
  const actions = useContext(Actions);
  const people = outsidersIn([thread]);
  const [asked, setAsked] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const dictated = useDictated();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The suggestions applied from here, by `suggestionKey`: an edited comment is a new one.
  const [applied, setApplied] = useState<ReadonlySet<string>>(new Set());
  const asking = people !== null && asked === printOf([thread]);
  // Only a current thread on lines of the head has lines to replace.
  const applicable =
    actions !== null && thread.current && !thread.plain && position?.newLine !== undefined;
  const suggested = thread.comments.flatMap((comment) =>
    suggestionsNumbered(comment.body).flatMap(({ part, block }) =>
      part.kind === "suggestion" ? [{ comment, block }] : [],
    ),
  );

  const post = async (run: () => Promise<string | null>) => {
    setBusy(true);
    const failed = await run();
    setError(failed);
    setBusy(false);
    return failed === null;
  };
  const sendIt = () => {
    setAsked(null);
    const send = actions?.send;
    if (send) void post(() => send(thread));
  };

  return (
    <article
      className="pr-card"
      data-resolved={thread.resolved}
      aria-label={thread.plain ? "Comment" : "Review thread"}
      aria-describedby={head}
    >
      {thread.comments.map((comment, index) => (
        <div className="pr-comment" key={comment.id}>
          <header id={index === 0 ? head : undefined}>
            <Face name={comment.author.login} kind={comment.author.isBot ? "bot" : "person"} />
            <span className="author" title={`${comment.author.login}, ${comment.createdAt.slice(0, 16).replace("T", " ")}`}>
              {/* Its chip says it is one. */}
              {comment.author.isBot
                ? comment.author.login.replace(/\[bot\]$/, "")
                : comment.author.login}
            </span>
            {comment.author.isBot ? (
              <span className="pr-chip">bot</span>
            ) : (
              comment.association !== undefined && (
                <span className="pr-chip">
                  {comment.association === "outside" ? "not a collaborator" : "teammate"}
                </span>
              )
            )}
            {index === 0 && (
              <span className="where" title={position?.path}>
                {whereOf(thread, files)}
              </span>
            )}
            {index === 0 && thread.resolved && <Badge>resolved</Badge>}
            {index === 0 && !thread.current && <Badge>outdated</Badge>}
          </header>
          <div className="pr-comment-body">
            {suggestionsNumbered(comment.body).map(({ part }, at) =>
              part.kind === "text" ? (
                <Markdown key={at} text={part.text} />
              ) : (
                <Suggestion key={at} part={part} thread={thread} files={files} />
              ),
            )}
          </div>
        </div>
      ))}
      {actions && (
        <div className="pr-actions">
          {actions.send && !thread.resolved && (
            <Button
              variant="primary"
              disabled={actions.sending}
              onClick={() => (people === null ? sendIt() : setAsked(printOf([thread])))}
            >
              {actions.sent(thread) ? "Send again" : `Send to ${actions.recipient(thread)}`}
            </Button>
          )}
          {applicable &&
            suggested.map(({ comment, block }) => {
              const key = suggestionKey(comment, block);
              return (
                <Button
                  key={key}
                  disabled={busy || applied.has(key)}
                  onClick={() =>
                    void post(() => actions.apply(thread.id, comment.id, block)).then((done) => {
                      if (done) setApplied((last) => new Set([...last, key]));
                    })
                  }
                >
                  {applied.has(key) ? "Applied" : "Apply suggestion"}
                </Button>
              );
            })}
          <Button
            variant={thread.plain ? "secondary" : "ghost"}
            aria-expanded={draft !== null}
            onClick={() => setDraft((last) => (last === null ? "" : last))}
          >
            Reply
          </Button>
          {!thread.resolved && !thread.plain && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => void post(() => actions.resolve(thread.id))}
            >
              Resolve
            </Button>
          )}
        </div>
      )}
      {asking && (
        <AskFirst people={people}>
          <Button disabled={actions?.sending} onClick={sendIt}>
            Send it anyway
          </Button>
          <Button variant="ghost" onClick={() => setAsked(null)}>
            Cancel
          </Button>
        </AskFirst>
      )}
      {actions && draft !== null && (
        <form
          className="pr-reply"
          onSubmit={(event) => {
            event.preventDefault();
            if (dictated.dictating) return;
            void post(() => actions.reply(thread.id, draft)).then((posted) => {
              if (posted) setDraft(null);
            });
          }}
        >
          <textarea
            aria-label="Your reply"
            rows={3}
            autoFocus
            ref={dictated.box}
            value={draft}
            disabled={busy}
            readOnly={dictated.writing}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="pr-actions">
            <Button type="submit" variant="primary" disabled={busy || dictated.dictating || draft.trim() === ""}>
              Post as you
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Dictation value={draft} onChange={setDraft} {...dictated.mic} />
          </div>
        </form>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

/** The lines a suggestion replaces, as the diff shows them, then those it puts there. */
function Suggestion({
  part,
  thread,
  files,
}: {
  part: BodyPart;
  thread: ReviewThread;
  files: PullView["files"];
}) {
  const at = thread.position && suggestedLines(thread.position, part.range);
  const lines = files.find((file) => file.path === thread.position?.path)?.lines ?? [];
  const old = at
    ? lines.filter(
        ({ kind, newLine }) =>
          (kind === "context" || kind === "add") &&
          newLine !== undefined &&
          newLine >= at.first &&
          newLine <= at.last,
      )
    : [];
  const next = part.text === "" ? [] : part.text.split("\n");
  return (
    <figure className="pr-suggestion" aria-label="Suggested change">
      <table>
        <tbody>
          {old.map((line) => (
            <tr key={`old-${line.newLine}`} data-kind="del">
              <td>{line.newLine}</td>
              <td>-</td>
              <td>{line.text}</td>
            </tr>
          ))}
          {next.map((text, index) => (
            <tr key={`new-${index}`} data-kind="add">
              <td>{at ? at.first + index : ""}</td>
              <td>+</td>
              <td>{text}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {next.length === 0 && old.length === 0 && <p>Remove these lines.</p>}
    </figure>
  );
}

/** A comment's parts, each suggestion with its place among the comment's suggestions: the
 *  main process finds the block it applies by it. */
function suggestionsNumbered(body: string) {
  let block = -1;
  return bodyParts(body).map((part) => ({
    part,
    block: part.kind === "suggestion" ? ++block : -1,
  }));
}
