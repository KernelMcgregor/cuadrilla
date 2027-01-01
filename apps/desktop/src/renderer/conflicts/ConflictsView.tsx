// Conflicts, as docs/design/47-conflicts.png draws it: the files in conflict, and for each conflict of
// the one picked both sides, what to keep of them, and the result, which you can edit. A file goes
// into the merge once you mark it resolved, and once all are, Finish commits it. A chat's can also be
// given to an agent, whose files you then review, or undo. The same view is a chat's tab
// (ConflictsPanel.tsx) and beside Source control's sidebar.

import { type ReactNode, useEffect, useRef, useState } from "react";

import type { Conflict, ConflictedFileResult, ConflictFile, WhichSide } from "../../main/conflicts";
import type { FileDiff } from "../../main/fileDiff";
import type { SyncResult } from "../../main/source";
import { chatPath, chatsChanged, problem } from "../chats/api";
import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import { Rows } from "../design/List";
import { split } from "../source/Changes";
import { gitChanged } from "../source/changed";
import { DiffPane, type Look } from "../source/DiffView";
import { usePolled } from "../source/polled";
import { at, type Place, placeKey } from "../source/runs";
import { shortBranch } from "../source/shortBranch";
import type { LiveState } from "../tasks/state";
import { endAll, leftIn, named, type Resolution, type Unfinished, unresolved } from "./conflicts";

interface At {
  place: Place;
  path: string;
}

/** `quiet`: the buttons stay as they are meanwhile, so that a click on one isn't lost. */
type Run = (work: () => Promise<SyncResult>, quiet?: boolean) => Promise<boolean>;

const isSame = (one: At, other: At) => one.path === other.path && placeKey(one.place) === placeKey(other.place);
const plural = (many: number, word: string) => `${many} ${word}${many === 1 ? "" : "s"}`;

export function ConflictsView({
  all,
  state,
  project,
  chat,
  resolution = null,
  working = false,
  start,
  onAgent,
}: {
  all: readonly Unfinished[];
  state: LiveState | null;
  project: string | null;
  /** The chat whose worktrees they are in; none: your checkout, where no agent works. */
  chat?: string;
  resolution?: Resolution | null;
  /** An agent of the chat works there now: nothing can be changed. */
  working?: boolean;
  /** The file to open first. */
  start?: string;
  /** Shows what the agent does. */
  onAgent?(agent: string): void;
}) {
  const [picked, setPicked] = useState<At | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const files = all.flatMap(({ place, state: { files } }) => files.map((file) => ({ place, file })));
  const here =
    files.find(({ place, file }) => picked !== null && isSame(picked, { place, path: file.path })) ??
    files.find(({ file }) => file.path === start) ??
    files.find(({ file }) => !file.resolved) ??
    files[0];
  const locked = busy || working || resolution?.working === true;
  const left = leftIn(all);
  const open = unresolved(all);
  const what = named(all);
  const canFinish = all.some(({ state: { operation } }) => operation !== null);

  // One after the other: a button pressed as the result's box is left waits for what that saves.
  const last = useRef<Promise<unknown>>(Promise.resolve());
  const run: Run = (work, quiet = false) => {
    if (!quiet) setBusy(true);
    const done = last.current.then(async () => {
      const result = await work().catch((failure: unknown): SyncResult => ({ ok: false, error: problem(failure) }));
      setError(result.ok ? null : result.error);
      if (!quiet) setBusy(false);
      gitChanged();
      return result.ok;
    });
    last.current = done;
    return done;
  };

  const ask = () =>
    run(async () => {
      await window.openfleet.agentd.call("POST", `${chatPath(project!, chat!)}/conflicts`, {});
      chatsChanged();
      return { ok: true };
    });
  const undo = (given: Resolution) =>
    run(async () => {
      for (const { place } of all) {
        const paths = given.files.filter(({ repo }) => (repo ?? undefined) === place.repo).map(({ path }) => path);
        if (paths.length === 0) continue;
        const result = await window.openfleet.git.reopenConflicts(paths, ...at(place));
        if (!result.ok) return result;
      }
      return { ok: true };
    });

  const main = all.find(({ place }) => here !== undefined && placeKey(place) === placeKey(here.place))?.state;
  return (
    <div className="conflicts">
      <Banner
        all={all}
        resolution={resolution}
        working={working}
        locked={locked}
        onAsk={chat !== undefined && project !== null && open > 0 ? () => void ask() : undefined}
        onUndo={(given) => void undo(given)}
        onAgent={onAgent}
      />
      <div className="conflicts-body">
        <section className="conflicts-files" aria-label="Conflicted files">
          <h3>Conflicted files</h3>
          <Rows>
            {files.map(({ place, file }) => (
              <li key={`${placeKey(place)}:${file.path}`}>
                <FileRow
                  repo={place.repo}
                  file={file}
                  current={file === here?.file}
                  onPick={() => setPicked({ place, path: file.path })}
                />
              </li>
            ))}
          </Rows>
        </section>
        <section className="conflicts-main" aria-label={here === undefined ? "Conflict" : `Conflicts of ${here.file.path}`}>
          {here !== undefined && main !== undefined && (
            <OneFile
              key={`${placeKey(here.place)}:${here.file.path}:${here.file.resolved}`}
              place={here.place}
              file={here.file}
              names={{ yours: main.yours, theirs: main.theirs }}
              state={state}
              locked={locked}
              run={run}
            />
          )}
          {error !== null && (
            <p className="conflicts-error" role="alert">
              {error}
            </p>
          )}
          <footer>
            <p>
              {left > 0
                ? `${plural(left, "conflict")} left in ${plural(files.filter(({ file }) => file.left > 0).length, "file")}`
                : open > 0
                  ? `${plural(open, "file")} to mark resolved`
                  : canFinish
                    ? "Every file is resolved"
                    : ""}
            </p>
            {here !== undefined && !here.file.resolved && (
              <Button
                disabled={locked || here.file.left > 0}
                onClick={() => {
                  const { place, file } = here;
                  void run(() => window.openfleet.git.resolveFile(file.path, ...at(place))).then(
                    // On to the next one that is left.
                    (done) => done && setPicked(null),
                  );
                }}
              >
                Mark this file resolved
              </Button>
            )}
            {canFinish && (
              <Button
                variant="primary"
                disabled={locked || open > 0}
                onClick={() =>
                  void run(async () => {
                    const failed = await endAll(all, "finishMerge", project);
                    return failed === null ? { ok: true } : { ok: false, error: failed };
                  })
                }
              >
                Finish the {what}
              </Button>
            )}
          </footer>
        </section>
      </div>
    </div>
  );
}

function Banner({
  all,
  resolution,
  working,
  locked,
  onAsk,
  onUndo,
  onAgent,
}: {
  all: readonly Unfinished[];
  resolution: Resolution | null;
  working: boolean;
  locked: boolean;
  /** None: no agent can be asked. */
  onAsk?(): void;
  onUndo(given: Resolution): void;
  onAgent?(agent: string): void;
}) {
  const files = all.reduce((sum, { state }) => sum + state.files.length, 0);
  const repos = all.length > 1 ? ` in ${all.length} repos` : "";
  const theirs = [...new Set(all.map(({ state }) => shortBranch(state.theirs)))];
  const changed = `${new Intl.ListFormat("en").format(theirs)} changed the same lines.`;
  const askButton = onAsk && (
    <Button disabled={locked} onClick={onAsk}>
      <Icon name="happened" size="sm" />
      Let an agent resolve them
    </Button>
  );
  let said: ReactNode;
  let buttons: ReactNode = askButton;
  if (resolution?.working) {
    said = (
      <>
        <strong>An agent is resolving them.</strong> You review what it wrote before the merge is finished.
      </>
    );
    buttons = onAgent && <Button onClick={() => onAgent(resolution.agent)}>See what it does</Button>;
  } else if (working) {
    said = (
      <>
        <strong>An agent of this chat is at work.</strong> You can go on once it is done.
      </>
    );
    buttons = null;
  } else if (resolution !== null) {
    said =
      resolution.failed !== null ? (
        <>
          <strong>The agent did not finish.</strong> {resolution.failed}
        </>
      ) : (
        <>
          <strong>An agent resolved them.</strong> Review each file and mark it resolved, then finish the merge.
        </>
      );
    buttons = (
      <>
        <Button
          disabled={locked}
          title="Puts the conflicts of its files back, as they were before anything was chosen"
          onClick={() => onUndo(resolution)}
        >
          Undo what it did
        </Button>
        {leftIn(all) > 0 && askButton}
      </>
    );
  } else if (unresolved(all) === 0) {
    said = (
      <>
        <strong>Every file is resolved.</strong> Finish the {named(all)} to commit it.
      </>
    );
  } else {
    said = (
      <>
        <strong>{changed}</strong>{" "}
        {files === 1 ? "1 file conflicts" : `${files} files conflict`}
        {repos}. Choose a side for each, edit{onAsk ? ", or let an agent do it" : " the result, then mark the file resolved"}.
      </>
    );
  }
  return (
    <div className="conflicts-banner">
      <Icon name="warning" size="sm" />
      <p>{said}</p>
      {buttons}
    </div>
  );
}

function FileRow({ repo, file, current, onPick }: { repo?: string; file: ConflictFile; current: boolean; onPick(): void }) {
  const [name, folder] = split(file.path);
  const where = [repo, folder].filter(Boolean).join(" · ");
  const [stands, text] = file.resolved
    ? ["resolved", "resolved"]
    : file.left === 0
      ? ["review", "to review"]
      : ["left", file.total > 1 ? `${file.left} of ${file.total} left` : "1 left"];
  return (
    <button type="button" title={file.path} aria-current={current || undefined} onClick={onPick}>
      <Icon name="document" size="sm" />
      <span className="name">{name}</span>
      {where !== "" && <span className="where">{where}</span>}
      <span className="stands" data-stands={stands}>
        {text}
      </span>
    </button>
  );
}

type Names = Record<WhichSide, string>;

function OneFile({
  place,
  file,
  names,
  state,
  locked,
  run,
}: {
  place: Place;
  file: ConflictFile;
  names: Names;
  state: LiveState | null;
  locked: boolean;
  run: Run;
}) {
  const git = window.openfleet.git;
  const { path } = file;
  const [index, setIndex] = useState(0);
  const read = usePolled(
    state,
    (): Promise<ConflictedFileResult> =>
      git.conflictedFile(path, ...at(place)).catch(() => ({ kind: "failed", error: "This file can't be read." })),
    `${file.left}`,
  );
  if (file.resolved) {
    return (
      <Reviewed key="staged" place={place} path={path} side="staged" state={state}>
        <Button disabled={locked} onClick={() => void run(() => git.reopenConflicts([path], ...at(place)))}>
          Resolve it again
        </Button>
      </Reviewed>
    );
  }
  if (read === undefined || read.kind === "gone") return <p className="pane-state">Reading the conflict…</p>;
  if (read.kind === "failed") {
    return (
      <p className="pane-state" role="alert" data-failed>
        {read.error}
      </p>
    );
  }
  const title = (
    <code title={path}>
      {place.repo !== undefined && `${place.repo} · `}
      {path}
    </code>
  );
  const side = (which: WhichSide, text: string | null) => (
    <Side which={which} name={names[which]} about={read.about[which]} text={text} />
  );

  if (read.kind === "whole") {
    const keep = (which: WhichSide) => () => void run(() => git.keepSide(path, which, ...at(place)));
    const does = (which: WhichSide) => (read.missing === which ? "deleted this file" : read.missing === null ? "changed this file" : "kept and changed it");
    return (
      <>
        <header>{title}</header>
        <div className="conflict-sides">
          {side("yours", `${shortBranch(names.yours)} ${does("yours")}.`)}
          {side("theirs", `${shortBranch(names.theirs)} ${does("theirs")}.`)}
        </div>
        <p className="conflict-note">Its lines can&rsquo;t be joined: keep the file of one side. It is then marked resolved.</p>
        <div className="conflict-choices">
          <Button disabled={locked} onClick={keep("yours")}>Keep yours</Button>
          <Button disabled={locked} onClick={keep("theirs")}>Keep theirs</Button>
        </div>
      </>
    );
  }
  if (read.conflicts.length === 0) {
    return (
      <Reviewed key="unstaged" place={place} path={path} side="unstaged" state={state}>
        <Button disabled={locked} onClick={() => void run(() => git.reopenConflicts([path], ...at(place)))}>
          Put the conflicts back
        </Button>
      </Reviewed>
    );
  }
  const number = Math.min(index, read.conflicts.length - 1);
  const conflict = read.conflicts[number];
  return (
    <>
      <header>
        {title}
        <span>
          conflict {number + 1} of {read.conflicts.length}
        </span>
        <nav aria-label="Conflicts of this file">
          <Button variant="link" disabled={number === 0} onClick={() => setIndex(number - 1)}>
            ‹ Previous
          </Button>
          <span aria-hidden>·</span>
          <Button variant="link" disabled={number === read.conflicts.length - 1} onClick={() => setIndex(number + 1)}>
            Next ›
          </Button>
        </nav>
      </header>
      <div className="conflict-sides">
        {side("yours", conflict.yours)}
        {side("theirs", conflict.theirs)}
      </div>
      <Choice
        key={number}
        conflict={conflict}
        locked={locked}
        onChoose={(result, quiet) =>
          run(() => {
            const { yours, theirs } = conflict;
            return git.chooseConflict(path, number, result, { yours, theirs }, ...at(place));
          }, quiet)
        }
      />
    </>
  );
}

function Side({ which, name, about, text }: { which: WhichSide; name: string; about: string | null; text: string | null }) {
  const title = which === "yours" ? "Yours" : "Theirs";
  const facts = [shortBranch(name), about].filter(Boolean).join(" · ");
  return (
    <section className="conflict-side" data-side={which} aria-label={title}>
      <header>
        <strong>{title}</strong>
        <span title={facts}>{facts}</span>
      </header>
      {text === "" ? <p className="placeholder">Nothing: these lines were deleted.</p> : <pre tabIndex={0}>{text}</pre>}
    </section>
  );
}

type Kept = "yours" | "theirs" | "both";

const joinedOf = ({ yours, theirs }: Conflict) =>
  (yours !== "" && !yours.endsWith("\n") && theirs !== "" ? `${yours}\n` : yours) + theirs;

const textOf = (conflict: Conflict, kept: Kept) => (kept === "both" ? joinedOf(conflict) : conflict[kept]);

/** Which button the result is of; null: something else. */
function keptOf(conflict: Conflict): Kept | null {
  if (conflict.result === null) return null;
  return (["yours", "theirs", "both"] as const).find((kept) => textOf(conflict, kept) === conflict.result) ?? null;
}

const LABELS: [Kept, string][] = [
  ["yours", "Keep yours"],
  ["theirs", "Keep theirs"],
  ["both", "Keep both"],
];

/** As its box has it: without the last line's end, which is put back as it is saved. */
const plain = (text: string | null) => (text ?? "").replace(/\r\n/g, "\n").replace(/\n$/, "");

/** What to keep of one conflict, and the result, saved as you leave its box. */
function Choice({
  conflict,
  locked,
  onChoose,
}: {
  conflict: Conflict;
  locked: boolean;
  onChoose(result: string, quiet?: boolean): Promise<boolean>;
}) {
  const { result } = conflict;
  const [from, setFrom] = useState<Kept | null>(() => keptOf(conflict));
  const [draft, setDraft] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const [focus, setFocus] = useState(false);
  useEffect(() => {
    if (!focus || result === null) return;
    box.current?.focus();
    setFocus(false);
  }, [focus, result]);
  const kept = keptOf(conflict) ?? from;
  const edited = result !== null && keptOf(conflict) === null;
  const text = draft ?? plain(result);

  // What you wrote stays in the box until the file is read with it, or for good if it can't be saved.
  const saved = plain(result);
  useEffect(() => setDraft((now) => (now !== null && plain(now) === saved ? null : now)), [saved]);
  return (
    <>
      <div className="conflict-choices" role="group" aria-label="What to keep">
        {LABELS.map(([each, label]) => (
          <Button
            key={each}
            variant={result !== null && kept === each ? "primary" : "secondary"}
            aria-pressed={result !== null && kept === each}
            disabled={locked}
            onClick={() => {
              setDraft(null);
              setFrom(each);
              void onChoose(textOf(conflict, each));
            }}
          >
            {label}
          </Button>
        ))}
        <Button
          disabled={locked}
          onClick={() => {
            setFocus(true);
            // Both, to take out what doesn't belong.
            if (result === null) {
              setFrom("both");
              void onChoose(joinedOf(conflict));
            }
          }}
        >
          Edit the result
        </Button>
      </div>
      {result !== null && (
        <section className="conflict-result" aria-label="Result">
          <header>
            <strong>Result</strong>
            <span>
              what will be committed: {kept ?? "edited"}
              {kept !== null && (edited || (draft !== null && draft !== saved)) && ", edited"}
            </span>
          </header>
          <textarea
            ref={box}
            aria-label="Result"
            spellCheck={false}
            readOnly={locked}
            rows={Math.max(1, text.split("\n").length)}
            value={text}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={({ relatedTarget }) => {
              // A side picked in its place is what is saved then.
              if (draft === null || draft === saved || relatedTarget?.closest(".conflict-choices")) return;
              void onChoose(draft, true);
            }}
          />
        </section>
      )}
    </>
  );
}

/** A file with no conflict left, as a diff from yours, or from the last commit once it is resolved. */
function Reviewed({
  place,
  path,
  side,
  state,
  children,
}: {
  place: Place;
  path: string;
  side: "staged" | "unstaged";
  state: LiveState | null;
  children: ReactNode;
}) {
  const [look, setLook] = useState<Look>("inline");
  const read = usePolled(state, () =>
    window.openfleet.git
      .diff(path, side, ...at(place))
      .catch((): FileDiff => ({ kind: "failed", error: "This change can't be shown." })),
  );
  return (
    <DiffPane path={path} sides={["Yours", "Result"]} read={read} look={look} onLook={setLook}>
      {children}
    </DiffPane>
  );
}
