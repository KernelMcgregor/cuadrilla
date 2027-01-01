// The file picked in Source control, before and after, as docs/design/44-source-by-task.png draws it:
// a bar with where the file is (the repository, before it the chat whose worktree that is), the
// file, its lines added and removed, Split or Inline, and what can be done with it; under it Monaco's diff editor (monaco.ts), with a header above each
// hunk, as 34-commit-choose.png draws them, to stage or unstage that hunk alone. What can't be
// drawn says so in its place.

import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { FileDiff } from "../../main/fileDiff";
import type { Hunk } from "../../main/hunks";
import type { Change } from "../../main/source";
import { useDark } from "../design/appearance";
import { Button } from "../design/Button";
import { Counts } from "../design/Counts";
import { Menu } from "../design/Menu";
import { useLiveState } from "../tasks/useLiveState";
import type { Picked } from "./Changes";
import type { Diff } from "./monaco";
import { usePolled } from "./polled";
import { at, type Place, placeKey, type Run, type RunIn } from "./runs";

export type Look = "split" | "inline";

const LOOKS = [
  ["split", "Split"],
  ["inline", "Inline"],
] as const;

/** What each side is, as git calls it. */
function titles({ side }: Picked, change: Change): [before: string, after: string] {
  if (side === "staged") return ["HEAD", "Staged"];
  if (change.unstaged === "conflicted") return ["Yours", "Working tree"];
  return [change.staged === null ? "HEAD" : "Staged", "Working tree"];
}

/** Must be keyed by the file and its side. */
export function DiffView({
  place,
  lead,
  about,
  actions,
  picked,
  change,
  look,
  onLook,
  run,
  onRun,
}: {
  place: Place;
  /** Where the file is, before it in the bar. */
  lead?: ReactNode;
  /** A line under the bar: whose the change is. */
  about?: ReactNode;
  /** In place of Stage and Unstage, which a chat's file has on its row. */
  actions?: ReactNode;
  picked: Picked;
  change: Change;
  look: Look;
  onLook(look: Look): void;
  run: Run;
  onRun: RunIn;
}) {
  const { state } = useLiveState();
  const { path, side } = picked;
  const git = window.openfleet.git;
  const read = usePolled(state, () =>
    git.diff(path, side, ...at(place)).catch(
      (): FileDiff => ({ kind: "failed", error: "This change can't be shown." }),
    ),
  );
  const action = side === "staged" ? "unstage" : "stage";
  const label = side === "staged" ? "Unstage" : "Stage";
  return (
    <DiffPane
      lead={lead}
      about={about}
      path={path}
      sides={titles(picked, change)}
      read={read}
      look={look}
      onLook={onLook}
      hunkAction={(hunk, index) => (
        <Button
          aria-label={`${label} hunk ${index + 1}`}
          disabled={run.busy !== null}
          onClick={() =>
            void onRun(placeKey(place), "changes", () => git[`${action}Hunk`](path, hunk, ...at(place)))
          }
        >
          {label} hunk
        </Button>
      )}
    >
      {actions ?? (
        <Button
          disabled={run.busy !== null}
          onClick={() =>
            void onRun(placeKey(place), "changes", () => git[action]([path], ...at(place)))
          }
        >
          {label}
        </Button>
      )}
    </DiffPane>
  );
}

/** A file before and after, under its bar. Must be keyed by what it shows. */
export function DiffPane({
  lead,
  about,
  path,
  sides: [before, after],
  read,
  look,
  onLook,
  hunkAction,
  children,
}: {
  /** What comes before the file in the bar. */
  lead?: ReactNode;
  /** A line under the bar. */
  about?: ReactNode;
  path: string;
  /** What each side is. */
  sides: readonly [before: string, after: string];
  /** Undefined until it is read. */
  read: FileDiff | undefined;
  look: Look;
  onLook(look: Look): void;
  /** What can be done with one of its hunks, in the hunk's header. */
  hunkAction?(hunk: Hunk, index: number): ReactNode;
  /** What can be done with it, at the bar's end. */
  children?: ReactNode;
}) {
  const [counts, setCounts] = useState<{ added: number; removed: number } | null>(null);
  return (
    <section className="source-main" aria-label={`Diff of ${path}`}>
      <header className="source-bar">
        {lead}
        <code className="path" title={path}>
          {path}
        </code>
        {counts !== null && read?.kind === "text" && <Counts {...counts} />}
        <span className="source-bar-end">
          {children}
          <Menu
            label="Diff view"
            text={
              <>
                {LOOKS.find(([value]) => value === look)![1]}
                <span className="caret" aria-hidden>
                  ▾
                </span>
              </>
            }
            items={LOOKS.map(([value, name]) => [name, () => onLook(value), value === look])}
          />
        </span>
      </header>
      {about}
      {read?.kind === "text" ? (
        <>
          {look === "split" && (
            <div className="diff-sides">
              <span>{before}</span>
              <span>{after}</span>
            </div>
          )}
          <Drawn
            path={path}
            read={read}
            look={look}
            onCounts={setCounts}
            hunkAction={hunkAction}
          />
        </>
      ) : (
        <Instead read={read} />
      )}
    </section>
  );
}

function Instead({ read }: { read: Exclude<FileDiff, { kind: "text" }> | undefined }) {
  if (read === undefined) return <p className="pane-state">Reading the diff…</p>;
  if (read.kind === "binary") return <p className="pane-state">A binary file.</p>;
  if (read.kind === "large") return <p className="pane-state">Too large to show.</p>;
  if (read.kind === "gone") return <p className="pane-state">No changes now.</p>;
  return (
    <p className="pane-state" role="alert" data-failed>
      {read.error}
    </p>
  );
}

function Drawn({
  path,
  read,
  look,
  onCounts,
  hunkAction,
}: {
  path: string;
  read: Extract<FileDiff, { kind: "text" }>;
  look: Look;
  onCounts(counts: { added: number; removed: number }): void;
  hunkAction?(hunk: Hunk, index: number): ReactNode;
}) {
  const dark = useDark();
  const host = useRef<HTMLDivElement>(null);
  const [diff, setDiff] = useState<Diff | null>(null);
  const [failed, setFailed] = useState(false);
  // Each hunk with its place above its lines.
  const [hunks, setHunks] = useState<{ hunk: Hunk; place: HTMLElement }[]>([]);
  // What it is made with; later changes go through the effects below.
  const first = useRef({ look, dark, onCounts });

  useEffect(() => {
    let made: Diff | null = null;
    let gone = false;
    import("./monaco").then(
      ({ createDiff }) => {
        if (gone || host.current === null) return;
        const { look, dark, onCounts } = first.current;
        made = createDiff(host.current, { label: path, split: look === "split", dark }, onCounts);
        setDiff(made);
      },
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
      made?.dispose();
    };
  }, [path]);
  useEffect(() => {
    if (diff === null) return;
    const { before, after, hunks = [] } = read;
    const places = diff.show({ before, after, hunks: hunks.map((hunk) => hunk.header) });
    setHunks(places.map((place, index) => ({ hunk: hunks[index], place })));
  }, [diff, read]);
  useEffect(() => diff?.split(look === "split"), [diff, look]);
  useEffect(() => diff?.dark(dark), [diff, dark]);

  if (failed) {
    return (
      <p className="pane-state" role="alert" data-failed>
        The diff can&rsquo;t be drawn.
      </p>
    );
  }
  return (
    <div className="diff-editor" data-look={look} ref={host}>
      {diff === null && <p className="pane-state">Reading the diff…</p>}
      {hunks.map(({ hunk, place }, index) =>
        createPortal(
          <>
            <code>{hunk.header}</code>
            {hunkAction?.(hunk, index)}
          </>,
          place,
          String(index),
        ),
      )}
    </div>
  );
}
