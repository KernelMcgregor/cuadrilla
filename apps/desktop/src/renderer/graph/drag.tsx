// Dragging a commit of History onto a branch, in the sidebar or at the tip of its lane, to cherry-pick
// it there (docs/design/54-move-work.png). What is dragged follows the pointer, and says what a drop
// would do; Escape lets go. The commit's menu does the same without a pointer.

import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { GraphCommit } from "../../main/git";
import { Icon } from "../design/Icon";
import { shortBranch } from "../source/shortBranch";

/** How far the pointer goes before a press is a drag. */
const FROM = 5;

interface Drag {
  commit: GraphCommit;
  x: number;
  y: number;
  /** The branch under the pointer that can take it. */
  onto: string | null;
}

const branchAt = (x: number, y: number): string | null =>
  document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-branch]")?.dataset.branch ?? null;

export function useCommitDrag(
  /** Whether the branch can take it: it lacks the commit. */
  takes: (commit: GraphCommit, branch: string) => boolean,
  onDrop: (commit: GraphCommit, branch: string) => void,
): {
  /** The commit that is dragged. */
  dragged: string | null;
  start(commit: GraphCommit, event: PointerEvent): void;
  ghost: ReactNode;
} {
  const [pressed, setPressed] = useState<{ commit: GraphCommit; x: number; y: number } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const now = useRef({ drag, takes, onDrop });
  now.current = { drag, takes, onDrop };

  useEffect(() => {
    if (pressed === null) return;
    const { commit } = pressed;
    let isOff = false;
    const end = () => {
      setPressed(null);
      setDrag(null);
    };
    const move = ({ clientX: x, clientY: y }: MouseEvent) => {
      if (isOff) return;
      if (now.current.drag === null && Math.hypot(x - pressed.x, y - pressed.y) < FROM) return;
      const branch = branchAt(x, y);
      setDrag({ commit, x, y, onto: branch !== null && now.current.takes(commit, branch) ? branch : null });
    };
    const up = () => {
      const { drag, onDrop } = now.current;
      end();
      if (drag === null && !isOff) return;
      // The press ends as a click on the row it began on, if it is still over it.
      const swallow = (event: MouseEvent) => event.stopPropagation();
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }));
      if (drag !== null && drag.onto !== null) onDrop(commit, drag.onto);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || now.current.drag === null) return;
      event.preventDefault();
      event.stopPropagation();
      // The button is still down: its release opens nothing.
      isOff = true;
      setDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", key, { capture: true });
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", key, { capture: true });
    };
  }, [pressed]);

  return {
    dragged: drag?.commit.hash ?? null,
    start: (commit, event) => {
      if (event.button === 0 && event.pointerType !== "touch") setPressed({ commit, x: event.clientX, y: event.clientY });
    },
    ghost: drag !== null && createPortal(<Ghost {...drag} />, document.body),
  };
}

function Ghost({ commit, x, y, onto }: Drag) {
  return (
    // Its end is under the pointer, so that what is to the right of it stays in sight.
    <div className="commit-drag" style={{ right: Math.min(window.innerWidth - x - 52, window.innerWidth - 300), top: y - 19 }}>
      <p>
        <Icon name="commit" size="sm" />
        <code>{commit.hash.slice(0, 7)}</code>
        <span>{commit.message || "No message"}</span>
      </p>
      {onto !== null && <p className="drop">Drop to cherry-pick onto {shortBranch(onto)}</p>}
    </div>
  );
}
