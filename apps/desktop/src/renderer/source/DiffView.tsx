// The file picked in Source control, before and after, as docs/design/29-source-two-repos.png
// draws it: a bar with the repository's switcher, the file, its lines added and removed, Split or
// Inline, and Stage or Unstage; under it Monaco's diff editor (monaco.ts). What can't be drawn
// says so in its place.

import { type ReactNode, useEffect, useRef, useState } from "react";

import type { FileDiff } from "../../main/fileDiff";
import type { Change } from "../../main/source";
import { useDark } from "../design/appearance";
import { Button } from "../design/Button";
import { Counts } from "../design/Counts";
import { Segmented } from "../design/Segmented";
import { useLiveState } from "../tasks/useLiveState";
import type { Picked } from "./Changes";
import type { Diff } from "./monaco";
import { usePolled } from "./polled";
import type { Run, RunIn } from "./runs";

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
  repo,
  switcher,
  picked,
  change,
  look,
  onLook,
  run,
  onRun,
}: {
  repo?: string;
  /** In a folder that holds several repositories. */
  switcher?: ReactNode;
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
    git.diff(path, side, repo).catch(
      (): FileDiff => ({ kind: "failed", error: "This change can't be shown." }),
    ),
  );
  const action = side === "staged" ? "unstage" : "stage";
  return (
    <DiffPane
      lead={switcher}
      path={path}
      sides={titles(picked, change)}
      read={read}
      look={look}
      onLook={onLook}
    >
      <Button
        disabled={run.busy !== null}
        onClick={() => void onRun(repo ?? "", "changes", () => git[action]([path], repo))}
      >
        {side === "staged" ? "Unstage" : "Stage"}
      </Button>
    </DiffPane>
  );
}

/** A file before and after, under its bar. Must be keyed by what it shows. */
export function DiffPane({
  lead,
  path,
  sides: [before, after],
  read,
  look,
  onLook,
  children,
}: {
  /** What comes before the file in the bar. */
  lead?: ReactNode;
  path: string;
  /** What each side is. */
  sides: readonly [before: string, after: string];
  /** Undefined until it is read. */
  read: FileDiff | undefined;
  look: Look;
  onLook(look: Look): void;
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
          <Segmented label="Diff view" options={LOOKS} value={look} onChange={onLook} />
          {children}
        </span>
      </header>
      {read?.kind === "text" ? (
        <>
          {look === "split" && (
            <div className="diff-sides">
              <span>{before}</span>
              <span>{after}</span>
            </div>
          )}
          <Drawn path={path} read={read} look={look} onCounts={setCounts} />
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
}: {
  path: string;
  read: Extract<FileDiff, { kind: "text" }>;
  look: Look;
  onCounts(counts: { added: number; removed: number }): void;
}) {
  const dark = useDark();
  const host = useRef<HTMLDivElement>(null);
  const [diff, setDiff] = useState<Diff | null>(null);
  const [failed, setFailed] = useState(false);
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
  useEffect(() => diff?.show(read), [diff, read]);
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
    </div>
  );
}
