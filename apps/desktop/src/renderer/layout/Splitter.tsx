// The handle between a side column and the centre: drag it, or focus it and use the arrow keys.

import type { KeyboardEvent, PointerEvent } from "react";

import { MAX_WIDTH, MIN_WIDTH, type Side } from "./model";

const STEP = 16;

export function Splitter({
  side,
  width,
  onResize,
}: {
  side: Side;
  width: number;
  onResize: (px: number) => void;
}) {
  // Moving right widens the left column and narrows the right one.
  const sign = side === "left" ? 1 : -1;

  function onKeyDown(event: KeyboardEvent) {
    const step = { ArrowRight: STEP, ArrowLeft: -STEP }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    onResize(width + sign * step);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = width;
    handle.setPointerCapture(event.pointerId);
    const move = (moved: globalThis.PointerEvent) =>
      onResize(startWidth + sign * (moved.clientX - startX));
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  }

  return (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize the ${side} column`}
      aria-valuenow={width}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
    />
  );
}
