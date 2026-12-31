// Your checkout alone in Source control, as docs/design/52-commit-and-push.png draws it (#781): the
// message, then a card for each repository with the branch it commits to, its files to tick and what
// it has to push, and Commit, or Commit and push with its other ways. A tick is Git's own index, so
// what you staged elsewhere is ticked here. Unticking a repository leaves it out and keeps its ticks.
// Another branch takes your uncommitted changes along (src/main/carry.ts).

import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";

import type { Change, SyncResult } from "../../main/source";
import { joinMessage, type Message, MessageBox, NO_MESSAGE } from "../changes/message";
import { Merging } from "../conflicts/Merging";
import { Button, IconButton } from "../design/Button";
import { Icon } from "../design/Icon";
import { Rows } from "../design/List";
import { Menu } from "../design/Menu";
import { useDraft } from "../layout/drafts";
import { mac } from "../palette/keys";
import type { LiveState } from "../tasks/state";
import { BranchMenu } from "./BranchMenu";
import { Discard, KIND, LETTER, type Picked, SHOWN, split } from "./Changes";
import { gitChanged } from "./changed";
import type { Seen } from "./Checkout";
import { type Mine, pushTarget, stageable, stagedOf, tally, tickOf, toPush } from "./commitTo";
import { PullDialog, PushDialog } from "./PushDialogs";
import { type Doing, IDLE, type Run, type RunIn } from "./runs";
import { count } from "./Section";
import { UNREADABLE } from "./Repos";

const SHOWS: readonly Doing[] = ["changes", "commit", "push"];

/** A commit of several repositories has one message, or one for each. */
type Said = "one" | "each";

/** What comes after the commit. `to`: another remote branch, by repository. */
type After = { push: false } | { push: true; to?: Record<string, string>; pull?: Record<string, string> };

export function CommitView({
  state,
  repos,
  seen,
  runs,
  onRun,
  picked,
  onPick,
  onConflicts,
  from,
}: {
  state: LiveState | null;
  /** The names of several; [undefined]: the folder's own. */
  repos: readonly (string | undefined)[];
  seen: Seen;
  runs: Partial<Record<string, Run>>;
  onRun: RunIn;
  picked: (Picked & { repo?: string }) | null;
  onPick(file: Picked, repo?: string): void;
  onConflicts(repo?: string, path?: string): void;
  from(path: string): string | undefined;
}) {
  const [leftOut, setLeftOut] = useDraft<Readonly<Record<string, boolean>>>("commit:left-out", {});
  const [said, setSaid] = useDraft<Said>("commit:said", "one");
  // One repository's message is the one it has under All tasks too.
  const several = repos.length > 1;
  const [shared, setShared] = useDraft<Message>(several ? "commit:*" : "commit:", NO_MESSAGE);
  const [own, setOwn] = useDraft<Readonly<Record<string, Message>>>("commit:own", {});
  const [asking, setAsking] = useState<"push" | "pull" | null>(null);
  const [alsoPush, setAlsoPush] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);

  const all = repos.flatMap((repo): Mine[] => {
    const source = seen[repo ?? ""];
    return source ? [{ repo, source }] : [];
  });
  const ordered = useOrder(all, all.length === repos.filter((repo) => seen[repo ?? ""] !== null).length);
  const isOut = ({ repo = "" }: Mine) => leftOut[repo] === true;
  const taken = ordered.filter((each) => !isOut(each) && stagedOf(each.source.changes).length > 0);
  const others = ordered.filter((each) => !taken.includes(each) && (each.source.ahead ?? 0) > 0);
  const apart = said === "each" && taken.length > 1;
  const messageOf = ({ repo = "" }: Mine) => joinMessage(apart ? (own[repo] ?? NO_MESSAGE) : shared);
  const busy = Object.values(runs).some((run) => run !== undefined && run.busy !== null);

  const why =
    taken.length === 0
      ? "Tick the files to commit."
      : taken.some((each) => messageOf(each) === "")
        ? "Write a message for the commit."
        : null;
  const whyNoPush = why ?? taken.map(noPush).find((each) => each !== null) ?? null;

  const commit = async (after: After) => {
    if (busy || (after.push ? whyNoPush : why) !== null) return;
    setAsking(null);
    setFailed(null);
    const git = window.openfleet.git;
    const sent = { shared, own };
    let pulled = false;
    const wrong: string[] = [];
    let every = true;
    for (const each of taken) {
      const { repo, source } = each;
      const key = repo ?? "";
      const message = messageOf(each);
      let committed = false;
      const done = await onRun(key, "commit", async (): Promise<SyncResult> => {
        const result = after.push
          ? await git.commitPush(message, after.to?.[key], repo, source.branch)
          : await git.commit(message, repo, undefined, source.branch);
        committed = result.ok || result.committed === true;
        return result;
      });
      if (committed && apart) setOwn((now) => (now[key] === sent.own[key] ? { ...now, [key]: NO_MESSAGE } : now));
      every &&= committed;
      const base = after.push ? after.pull?.[key] : undefined;
      if (!done || base === undefined) continue;
      const { subject, body } = apart ? sent.own[key] : sent.shared;
      const pull = await git
        .openBranchPull({ base, title: subject.trim(), body: body.trim() }, repo)
        .catch((error: unknown) => ({ ok: false as const, error: String(error) }));
      const where = repo === undefined ? "" : ` in ${repo}`;
      if (pull.ok) pulled = true;
      else wrong.push(`Pushed, but no pull request${where}: ${pull.error}`);
    }
    // What you wrote meanwhile is the next one's.
    if (every && !apart) setShared((now) => (now === sent.shared ? NO_MESSAGE : now));
    if (every && after.push && alsoPush) for (const { repo } of others) await push(repo);
    // The pull requests that show are read again.
    if (pulled) gitChanged();
    if (wrong.length > 0) setFailed(wrong.join("\n"));
  };
  const push = (repo?: string) =>
    onRun(repo ?? "", "push", () => window.openfleet.git.sync("push", repo));

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(mac() ? event.metaKey : event.ctrlKey)) return;
    event.preventDefault();
    void commit({ push: false });
  };
  const placeholder = `Message (${mac() ? "⌘↵" : "Ctrl+Enter"} to commit)`;
  const targets = taken.map(({ source }) => pushTarget(source));
  const branches = [...new Set(taken.map(({ source }) => source.branch ?? ""))];

  return (
    <div className="commit-view" role="group" aria-label="Commit your checkout">
      {!apart && (
        <div onKeyDown={onKeyDown}>
          <MessageBox message={shared} onChange={setShared} placeholder={placeholder} about="Optional description…" />
        </div>
      )}
      {taken.length > 1 && (
        <label className="commit-said">
          <input type="checkbox" checked={apart} onChange={() => setSaid(apart ? "one" : "each")} />
          A message for each repository
        </label>
      )}
      {repos.map(
        (repo) =>
          seen[repo ?? ""] === null && (
            <p key={repo ?? ""} className="source-error" role="alert">
              {repo}: {UNREADABLE}.
            </p>
          ),
      )}
      {all.length === 0 && <p className="source-line placeholder">Reading Git…</p>}
      {ordered.map((each) => {
        const key = each.repo ?? "";
        return (
          <Card
            key={key}
            of={each}
            repos={repos}
            state={state}
            taken={taken.includes(each)}
            run={runs[key] ?? IDLE}
            busy={busy}
            onRun={onRun}
            onTake={(take) => setLeftOut((now) => ({ ...now, [key]: !take }))}
            onPush={() => void push(each.repo)}
            picked={picked !== null && picked.repo === each.repo ? picked : null}
            onPick={(file) => onPick(file, each.repo)}
            onConflicts={(path) => onConflicts(each.repo, path)}
            from={from}
          >
            {apart && taken.includes(each) && (
              <div className="commit-own" onKeyDown={onKeyDown}>
                <MessageBox
                  message={own[key] ?? NO_MESSAGE}
                  onChange={(next) => setOwn((now) => ({ ...now, [key]: next }))}
                  placeholder={`Message for ${key}`}
                  about="Optional description…"
                />
              </div>
            )}
          </Card>
        );
      })}
      <div className="commit-bar">
        <span className="tally">{tally(taken)}</span>
        <Button disabled={busy || why !== null} title={why ?? undefined} onClick={() => void commit({ push: false })}>
          Commit
        </Button>
        <Menu
          label="Commit and push"
          text="Commit and push ▾"
          variant="primary"
          disabled={busy || whyNoPush !== null}
          title={whyNoPush ?? undefined}
          over
          items={[
            [
              "Commit and push",
              () => void commit({ push: true }),
              undefined,
              { icon: "push", detail: `to ${targets.join(", ")}` },
            ],
            [
              "Commit and push to another branch…",
              () => setAsking("push"),
              undefined,
              { icon: "source", detail: "any remote branch, or a new one" },
            ],
            [
              "Commit, push and open a pull request",
              () => setAsking("pull"),
              undefined,
              { icon: "merge", detail: `${branches.join(", ")} into a branch you pick` },
            ],
            [
              "Commit only",
              () => void commit({ push: false }),
              undefined,
              { icon: "commit", detail: "push later from the repo’s row" },
            ],
          ]}
          footer={
            others.length > 0 && (
              <label className="commit-also">
                <input type="checkbox" checked={alsoPush} onChange={() => setAlsoPush(!alsoPush)} />
                {others.length === 1
                  ? `Also push ${others[0].repo ?? "your"}’s ${count(others[0].source.ahead ?? 0, "commit")}`
                  : `Also push the commits of ${others.map(({ repo }) => repo).join(" and ")}`}
              </label>
            )
          }
        />
      </div>
      {failed !== null && (
        <p className="source-error" role="alert">
          {failed}
        </p>
      )}
      <p className="commit-help">
        {several ? "Untick a repo to leave it out of the commit. " : ""}
        <em>Commit to</em> picks the branch; ▾ pushes to another one.
      </p>
      {asking === "push" && (
        <PushDialog of={taken} onClose={() => setAsking(null)} onPush={(to) => void commit({ push: true, to })} />
      )}
      {asking === "pull" && (
        <PullDialog of={taken} onClose={() => setAsking(null)} onOpen={(pull) => void commit({ push: true, pull })} />
      )}
    </div>
  );
}

/** Why the repository's commit can't be pushed, or null. */
function noPush({ repo, source }: Mine): string | null {
  if (pushTarget(source) !== null) return null;
  const where = repo === undefined ? "This folder" : repo;
  if (source.branch === null) return `${where} has no branch checked out.`;
  return source.remotes.length === 0
    ? `${where} has no remote.`
    : `${where} has several remotes, none of them origin.`;
}

/** Those with something staged first, as they were when the view opened: none moves as you tick. */
function useOrder(all: Mine[], isRead: boolean): Mine[] {
  const order = useRef<string[] | null>(null);
  if (order.current === null && isRead && all.length > 0) {
    const has = ({ source }: Mine) => Number(stagedOf(source.changes).length > 0);
    order.current = all.toSorted((a, b) => has(b) - has(a)).map(({ repo = "" }) => repo);
  }
  const rank = ({ repo = "" }: Mine) => (order.current?.indexOf(repo) ?? -1) + 1 || Infinity;
  return all.toSorted((a, b) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b)));
}

function Tick({
  label,
  state,
  disabled,
  onToggle,
}: {
  label: string;
  state: "all" | "some" | "none";
  disabled: boolean;
  onToggle(): void;
}) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = state === "some";
  });
  return (
    <input
      ref={box}
      type="checkbox"
      aria-label={label}
      checked={state !== "none"}
      disabled={disabled}
      onChange={onToggle}
    />
  );
}

function Card({
  of: { repo, source },
  repos,
  state,
  taken,
  run,
  busy,
  onRun,
  onTake,
  onPush,
  picked,
  onPick,
  onConflicts,
  from,
  children,
}: {
  of: Mine;
  repos: readonly (string | undefined)[];
  state: LiveState | null;
  /** It is in the commit. */
  taken: boolean;
  run: Run;
  busy: boolean;
  onRun: RunIn;
  onTake(take: boolean): void;
  onPush(): void;
  picked: Picked | null;
  onPick(file: Picked): void;
  onConflicts(path?: string): void;
  from(path: string): string | undefined;
  /** Its own message. */
  children: ReactNode;
}) {
  const [discarding, setDiscarding] = useState<Change | null>(null);
  const git = window.openfleet.git;
  const key = repo ?? "";
  const name = repo ?? state?.projects[0]?.name ?? "This folder";
  const { changes } = source;
  const change = (work: () => Promise<SyncResult>) => void onRun(key, "changes", work);
  const paths = stageable(changes);
  const take = () => {
    if (taken) return onTake(false);
    onTake(true);
    // Its ticks as you left them, else all of it.
    if (stagedOf(changes).length === 0 && paths.length > 0) change(() => git.stage(paths, repo));
  };
  const waiting = toPush(source);
  const { failed } = run;
  return (
    <section className="commit-repo" aria-label={name} data-taken={taken}>
      <header>
        <Tick
          label={`Commit ${name}`}
          state={taken ? "all" : "none"}
          disabled={busy || (stagedOf(changes).length === 0 && paths.length === 0)}
          onToggle={take}
        />
        <Icon name="folder" size="sm" />
        <h3 title={name}>{name}</h3>
        <span className="to">Commit to</span>
        <BranchMenu
          label={`Commit ${name} to`}
          text={
            <>
              <Icon name="source" size="sm" />
              <span className="shown">{source.branch ?? `Detached at ${source.head ?? "no commit"}`}</span>
              <span className="caret" aria-hidden>
                ▾
              </span>
            </>
          }
          state={state}
          repo={repo}
          repos={repos}
          run={run}
          onRun={onRun}
        />
      </header>
      <Merging key={key} place={{ repo }} working={false} onOpen={() => onConflicts()} />
      {children}
      {changes.length > 0 && (
        <Rows>
          {changes.slice(0, SHOWN).map((each) => {
            const { path, staged, unstaged } = each;
            const [file, folder] = split(path);
            const kind = staged ?? unstaged!;
            const tick = tickOf(each);
            const chat = from(repo === undefined ? path : `${repo}/${path}`);
            const isConflict = unstaged === "conflicted";
            return (
              <li key={path} className="change" data-kind={kind} data-from={chat !== undefined}>
                <Tick
                  label={`Commit ${path}`}
                  state={tick}
                  disabled={busy || isConflict}
                  onToggle={() => {
                    if (tick === "none") onTake(true);
                    change(() => (tick === "none" ? git.stage([path], repo) : git.unstage([path], repo)));
                  }}
                />
                <button
                  type="button"
                  className="change-open"
                  title={each.from === null ? path : `${each.from} → ${path}`}
                  aria-current={picked?.path === path || undefined}
                  onClick={() =>
                    isConflict ? onConflicts(path) : onPick({ path, side: staged === null ? "unstaged" : "staged" })
                  }
                >
                  <Icon name="document" size="sm" />
                  <span className="name">{file}</span>
                  <span className="folder">{folder}</span>
                  {chat !== undefined && (
                    <span className="from" title={`from ${chat}`}>{`from ${chat}`}</span>
                  )}
                </button>
                {unstaged !== null && !isConflict && (
                  <span className="change-actions">
                    <IconButton
                      icon="undo"
                      label={`Discard changes to ${path}`}
                      disabled={busy}
                      onClick={() => setDiscarding(each)}
                    />
                  </span>
                )}
                <span className="kind" role="img" title={KIND[kind]} aria-label={KIND[kind]}>
                  {LETTER[kind]}
                </span>
              </li>
            );
          })}
          {changes.length > SHOWN && <li className="placeholder">
              and {changes.length - SHOWN} more, {stagedOf(changes.slice(SHOWN)).length} of them ticked
            </li>}
        </Rows>
      )}
      {failed !== null && SHOWS.includes(failed.doing) && (
        <p className="source-error" role="alert">
          {failed.error}
        </p>
      )}
      {waiting !== null && (
        <div className="commit-push">
          <Icon name="push" size="sm" />
          <span className="words" title={waiting}>
            {waiting}
          </span>
          <Button aria-label={`Push ${name}`} disabled={busy} onClick={onPush}>
            {run.busy === "push" ? "Pushing…" : "Push"}
          </Button>
        </div>
      )}
      {discarding !== null && (
        <Discard
          change={discarding}
          working={false}
          onClose={() => setDiscarding(null)}
          onDiscard={() => {
            setDiscarding(null);
            change(() => git.discard(discarding.path, repo));
          }}
        />
      )}
    </section>
  );
}
