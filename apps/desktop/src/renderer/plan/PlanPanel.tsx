// The Plan tab: the plan a plan decision is about, as Markdown titled with its heading, its numbered
// steps as a table. Anything in it takes a comment, a card beside it; Ask for changes sends them,
// each quoting its line. Edit, in the menu beside the title, changes the Markdown itself, which
// Approve plan then saves before it answers. Earlier versions are in that menu, read only. It
// shows the open chat's plan: the Inbox opens a review here, else the newest of the chat's plans
// that waits for you, else the last one you answered (selection.ts).

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { Badge } from "../design/Badge";
import { Button, IconButton } from "../design/Button";
import { Icon } from "../design/Icon";
import { Markdown, TaskBox } from "../design/Markdown";
import { Menu, type MenuItem } from "../design/Menu";
import { HeaderActions } from "../chats/HeaderActions";
import { NoChat } from "../chats/NoChat";
import { useOpenChat, type OpenChat } from "../chats/open";
import { Dictation } from "../dictation/Dictation";
import { useBoxesDictated, useDictated, useTellDictating } from "../dictation/useDictated";
import { answerPath } from "../inbox/inbox";
import { useLiveState } from "../tasks/useLiveState";
import {
  APPROVE,
  APPROVE_EDITED,
  asPlanView,
  commentable,
  keepPlanningAnswer,
  planBlocks,
  planLines,
  planPath,
  titleOf,
  type PlanBlock,
  type PlanView,
} from "./plan";
import { answeringPlan, chatPlan, onSelectPlan, selectPlan, writingPlan } from "./selection";

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export function PlanPanel() {
  const chat = useOpenChat();
  const { state } = useLiveState();
  const [, setPicks] = useState(0);
  useEffect(() => onSelectPlan(() => setPicks((count) => count + 1)), []);
  if (chat === null) return <NoChat>A chat's plan shows here.</NoChat>;
  const id = chatPlan(chat, state?.decisions ?? []);
  if (id === null) {
    return (
      <p className="tab-empty">{chat.plans ? "No plan yet." : "This chat has no plan."}</p>
    );
  }
  // A review of its own per decision: comments and edits never carry to another plan.
  return <Review key={id} id={id} chat={chat} />;
}

function Review({ id, chat }: { id: number; chat: OpenChat }) {
  const { state, starts } = useLiveState();
  const [view, setView] = useState<PlanView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<number | null>(null);
  const [comments, setComments] = useState<Map<number, string>>(new Map());
  // Those being written.
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const { dictating, onDictating } = useBoxesDictated();
  const [sending, setSending] = useState(false);
  // Approving drops what you wrote: asked first.
  const [dropping, setDropping] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const latest = useRef(0);
  const list = useRef<HTMLOListElement>(null);
  useSpread(list);
  const unsent =
    sent === null &&
    ((draft !== null && draft !== view?.text) ||
      [...comments.values()].some((comment) => comment.trim() !== ""));
  useEffect(() => {
    writingPlan(id, unsent);
    return () => writingPlan(id, false);
  }, [id, unsent]);

  const read = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const next = asPlanView(await window.openfleet.agentd.call("GET", planPath(id)));
      if (ticket !== latest.current) return;
      if (next === null) throw new Error("The service sent no plan.");
      setView(next);
      setShown((now) => now ?? next.n);
      setDraft((now) => now ?? next.text);
      setError(null);
    } catch (failure) {
      if (ticket === latest.current) setError(message(failure));
    }
  }, [id]);

  useEffect(() => {
    void read();
  }, [read, starts]);

  const version =
    view === null || shown === null || shown === view.n
      ? null
      : view.versions.find((each) => each.n === shown);
  const text = version?.text ?? view?.text ?? "";
  const lines = useMemo(() => planLines(text), [text]);
  const blocks = useMemo(
    () => planBlocks(lines, new Set(chat.team.map((agent) => agent.name))),
    [lines, chat.team],
  );

  if (view === null) {
    return error === null ? (
      <p className="tab-empty">Reading the plan…</p>
    ) : (
      <p className="tab-empty error" role="alert">
        {error}
        <Button onClick={() => void read()}>Try again</Button>
      </p>
    );
  }

  const current = version === null;
  const edited = draft !== null && draft !== view.text;
  const live = view.editable && sent === null;
  const written = [...comments.values()].filter((comment) => comment.trim() !== "").length;
  const title = titleOf(version ? version.heading : view.heading, version ? version.n : view.n);
  // The plan's own title is the tab's.
  const body = blocks[0]?.level === 1 && blocks[0].content === title ? blocks.slice(1) : blocks;
  // A newer plan of the same agent, waiting in the Inbox: this review has been replaced.
  const newer = state?.decisions.find(
    (each) =>
      each.kind === "plan" &&
      each.agent_id === view.agent_id &&
      each.id > id &&
      (each.state === undefined || each.state === "open"),
  );
  const writer = chat.team.find((agent) => agent.id === view.agent_id);
  const who = view.agent_id === chat.id || !writer ? "The lead" : writer.name;

  async function answer(given: string, save: string | null = null) {
    if (view !== null) answeringPlan(id, view.agent_id);
    setDropping(false);
    setSending(true);
    setError(null);
    try {
      if (save !== null) await window.openfleet.agentd.call("POST", planPath(id), { text: save });
      await window.openfleet.agentd.call("POST", answerPath(id), { answer: given });
      setSent(given.split("\n")[0]);
      setEditing(false);
      setOpen(new Set());
      await read();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setSending(false);
    }
  }

  const setComment = (at: number, value: string) =>
    setComments((now) => new Map(now).set(at, value));
  const dropComment = (at: number) =>
    setComments((now) => {
      const next = new Map(now);
      next.delete(at);
      return next;
    });
  const write = (at: number, writing: boolean) =>
    setOpen((now) => {
      const next = new Set(now);
      if (writing) next.add(at);
      else next.delete(at);
      return next;
    });

  function comment(at: number) {
    if (!comments.has(at)) setComment(at, "");
    write(at, true);
  }

  const approve = () => void (edited ? answer(APPROVE_EDITED, draft) : answer(APPROVE));

  /** Sends every comment, added or not; with none, opens one to write. */
  function askForChanges() {
    setDropping(false);
    if (written > 0) {
      return void answer(keepPlanningAnswer(lines, comments));
    }
    setEditing(false);
    const first = [...comments.keys()][0] ?? body.find(commentable)?.at;
    if (first !== undefined) comment(first);
  }

  const items: MenuItem[] = [
    ...(current && live
      ? ([[editing ? "Show the plan" : "Edit the plan", () => setEditing(!editing)]] as MenuItem[])
      : []),
    ...(live && edited ? ([["Undo my edits", () => setDraft(view.text)]] as MenuItem[]) : []),
    ...(view.versions.length > 1
      ? view.versions.map(({ n }): MenuItem => [
          n === view.n ? `Plan ${n} (under review)` : `Plan ${n}`,
          () => {
            setShown(n);
            setEditing(false);
          },
          n === (shown ?? view.n),
        ])
      : []),
  ];

  return (
    <article className="plan" aria-label="Plan">
      {live && current && (
        <HeaderActions>
          <Button
            onClick={askForChanges}
            disabled={sending || edited || dictating}
            title={edited ? "Undo your edits first" : undefined}
            aria-description={edited ? "Undo your edits first" : undefined}
          >
            Ask for changes
          </Button>
          <Button
            variant="primary"
            onClick={() => (written > 0 ? setDropping(true) : approve())}
            disabled={sending || dictating}
          >
            {edited ? "Approve with my edits" : "Approve plan"}
          </Button>
        </HeaderActions>
      )}
      {dropping && live && current && written > 0 ? (
        <div className="plan-banner" role="alert">
          <Icon name="inbox" size="sm" />
          <p>
            <strong>
              Approve without your {written === 1 ? "comment" : `${written} comments`}?
            </strong>{" "}
            {who} won't get {written === 1 ? "it" : "them"}.
          </p>
          <Button onClick={() => setDropping(false)}>Cancel</Button>
          <Button variant="primary" disabled={sending} onClick={approve}>
            Approve anyway
          </Button>
        </div>
      ) : newer !== undefined ? (
        <div className="plan-banner">
          <Icon name="inbox" size="sm" />
          <p>
            <strong>{who} wrote a newer plan.</strong>
          </p>
          <Button onClick={() => selectPlan(newer.id, newer.agent_id)}>Open the newer plan</Button>
        </div>
      ) : (
        live &&
        current && (
          <div className="plan-banner">
            <Icon name="inbox" size="sm" />
            <p>
              <strong>{who} is waiting for you.</strong> Approve the plan, or ask for changes and it
              will revise.
            </p>
          </div>
        )
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <header>
        <h2>
          <Markdown text={title} inline />
        </h2>
        {current && !live && <Badge>Closed</Badge>}
        {items.length > 0 && <Menu label="Plan actions" items={items} />}
      </header>

      {current && editing ? (
        <textarea
          className="plan-edit"
          aria-label="Plan text"
          rows={Math.min(40, Math.max(10, (draft ?? "").split("\n").length + 1))}
          value={draft ?? ""}
          onChange={(event) => setDraft(event.target.value)}
        />
      ) : (
        <ol className="plan-lines" aria-label="Plan lines" ref={list}>
          {body.map((block) => {
            const text = comments.get(block.at);
            return (
              <li key={block.at} data-kind={block.kind} data-commented={text !== undefined}>
                <Block block={block} />
                {current && live && commentable(block) && text === undefined && (
                  <IconButton
                    icon="add"
                    className="comment-button"
                    label={`Comment on ${placeOf(block)}`}
                    onClick={() => comment(block.at)}
                  />
                )}
                {current && text !== undefined && (
                  <Comment
                    block={block}
                    text={text}
                    writing={live && open.has(block.at)}
                    live={live}
                    dictating={dictating}
                    onChange={(value) => setComment(block.at, value)}
                    onDictating={onDictating}
                    onWrite={(writing) => {
                      if (!writing && text.trim() === "") dropComment(block.at);
                      write(block.at, writing);
                    }}
                    onDelete={() => {
                      dropComment(block.at);
                      write(block.at, false);
                    }}
                  />
                )}
              </li>
            );
          })}
        </ol>
      )}
    </article>
  );
}

/** Where a comment is: its step, else its line. */
const placeOf = ({ step, at }: PlanBlock) => (step === null ? `line ${at + 1}` : `step ${step.number}`);

function Comment({
  block,
  text,
  writing,
  live,
  dictating,
  onChange,
  onDictating,
  onWrite,
  onDelete,
}: {
  block: PlanBlock;
  text: string;
  writing: boolean;
  live: boolean;
  dictating: boolean;
  onChange(value: string): void;
  onDictating(active: boolean): void;
  onWrite(writing: boolean): void;
  onDelete(): void;
}) {
  const dictated = useDictated();
  useTellDictating(dictated.dictating, onDictating);
  return (
    <div className="plan-comment">
      <p className="plan-comment-head">
        You · {placeOf(block)}
        {live && (
          <IconButton icon="close" label={`Delete the comment on ${placeOf(block)}`} disabled={dictating} onClick={onDelete} />
        )}
      </p>
      {writing ? (
        <>
          <textarea
            aria-label={`Comment on ${placeOf(block)}: ${block.raw.trim()}`}
            rows={1}
            autoFocus
            value={text}
            ref={dictated.box}
            readOnly={dictated.writing}
            onChange={(event) => onChange(event.target.value)}
          />
          <div className="plan-comment-actions">
            <Button onClick={() => onWrite(false)} disabled={dictating}>
              Add to my answer
            </Button>
            <Dictation value={text} onChange={onChange} {...dictated.mic} />
          </div>
        </>
      ) : (
        <>
          <p className="body">{text}</p>
          {live && (
            <div className="plan-comment-actions">
              <Button aria-label={`Change the comment on ${placeOf(block)}`} onClick={() => onWrite(true)}>
                Change
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Between two comments in the margin. */
const APART = 8;

/** Keeps the margin's cards off each other: each is beside its line, or under the card before
 *  it. In a narrow tab the cards are in the text (styles.css), and nothing moves. */
function useSpread(list: { readonly current: HTMLElement | null }) {
  useLayoutEffect(() => {
    const element = list.current;
    if (element === null) return;
    const spread = () => {
      let free = -Infinity;
      for (const card of element.querySelectorAll<HTMLElement>(".plan-comment")) {
        card.style.translate = "";
        if (getComputedStyle(card).position !== "absolute") continue;
        const { top, height } = card.getBoundingClientRect();
        const down = Math.max(0, free - top);
        if (down > 0) card.style.translate = `0 ${down}px`;
        free = top + down + height + APART;
      }
    };
    spread();
    if (typeof ResizeObserver === "undefined") return;
    // A card grows as you write in it, and the tab's width moves the lines.
    const sizes = new ResizeObserver(spread);
    sizes.observe(element);
    for (const card of element.querySelectorAll(".plan-comment")) sizes.observe(card);
    return () => sizes.disconnect();
  });
}

/** A task list's item: its box, and what it says. */
const TASK = /^\[([ xX])\]\s+(.*)$/;

function Block({ block }: { block: PlanBlock }) {
  const { step } = block;
  if (step !== null) {
    return (
      <div className="plan-step">
        <span className="plan-step-number">{step.number}</span>
        <span className="plan-step-text">
          <Markdown text={step.text} inline />
        </span>
        {step.who !== null && <span className="plan-step-who">{step.who}</span>}
        {step.time !== null && <span className="plan-step-time">{step.time}</span>}
      </div>
    );
  }
  switch (block.kind) {
    case "heading":
      return (
        // Below the tab's title (h2), whatever the plan's own levels.
        <span
          className="md-heading"
          data-level={block.level}
          role="heading"
          aria-level={Math.max(3, block.level + 1)}
        >
          <Markdown text={block.content} inline />
        </span>
      );
    case "bullet": {
      const [, box, rest] = TASK.exec(block.content) ?? [];
      return (
        <span className="md-bullet" data-task={box !== undefined}>
          {box !== undefined && <TaskBox done={box !== " "} />}
          <Markdown text={rest ?? block.content} inline />
        </span>
      );
    }
    case "code":
      return <code className="md-code">{block.raw}</code>;
    default:
      return (
        <div className="md-text">
          <Markdown text={block.text} file />
        </div>
      );
  }
}
