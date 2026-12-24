// What you want changed about the element picked in the preview, written beside it. The page is a
// view of its own that covers everything the window draws there, so while the box is open a still
// of the page, taken as the element was picked, stands in for it.

import { useEffect, useRef, useState } from "react";

import type { PickedElement } from "../../main/elementPick";
import type { Still } from "../../main/previews";
import { Button } from "../design/Button";
import { withAttachments } from "../session/attachments";

export interface Pick {
  element: PickedElement;
  /** Null when the page gave no image: its place stays empty. */
  still: Still | null;
  /** The agent the words go to. */
  to: { id: string; name: string };
}

// The design's sizes (screen 7); the width and height are the box's in styles.css.
const WIDTH = 322;
const HEIGHT = 88;
/** Between the element and the box, and between the box and the page's edge. */
const GAP = 69;
const EDGE = 12;
/** How far the box starts above the element beside it. */
const LIFT = 6;

const between = (least: number, value: number, most: number) =>
  Math.max(least, Math.min(value, most));

/** Where the box goes in an area of this size: beside the element, else under or over it. */
export function boxPlace(
  box: { x: number; y: number; width: number; height: number },
  area: { width: number; height: number },
): { left: number; top: number } {
  const most = Math.max(EDGE, area.width - WIDTH - EDGE);
  const right = box.x + box.width;
  if (right + EDGE <= most) {
    return {
      left: Math.min(right + GAP, most),
      top: between(EDGE, box.y - LIFT, Math.max(EDGE, area.height - HEIGHT - EDGE)),
    };
  }
  const under = box.y + box.height + EDGE;
  const fits = under + HEIGHT + EDGE <= area.height;
  return {
    left: between(EDGE, box.x, most),
    top: fits ? under : Math.max(EDGE, box.y - HEIGHT - EDGE),
  };
}

/** `NumberRoll · Ticker.ts:92`: the nearest component and the line that made the element. */
export function elementName({ components, source, tag, selector }: PickedElement): string {
  const line = source?.split("/").at(-1)?.replace(/^([^:]+:\d+):\d+$/, "$1");
  return [components[0] ?? `<${tag}>`, line ?? selector].join(" · ");
}

export function PickBox({
  pick,
  area,
  onClose,
}: {
  pick: Pick;
  /** The size of the page's place in the window. */
  area: { width: number; height: number };
  onClose(): void;
}) {
  const { element, still, to } = pick;
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Drawn from its bytes: the window's content policy allows no image of another origin.
  useEffect(() => {
    if (still === null) return;
    let gone = false;
    createImageBitmap(new Blob([new Uint8Array(still.png)], { type: "image/png" })).then(
      (image) => {
        const target = canvas.current;
        if (gone || target === null) return;
        target.width = image.width;
        target.height = image.height;
        target.getContext("2d")?.drawImage(image, 0, 0);
      },
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [still]);

  /** A click beside the box closes it, unless something is written: Escape does then. */
  const leave = () => (text.trim() === "" ? onClose() : field.current?.focus());

  async function send() {
    if (busy) return;
    if (text.trim() === "") return field.current?.focus();
    setBusy(true);
    setError(null);
    try {
      await window.openfleet.agentd.call(
        "POST",
        `/api/agents/${encodeURIComponent(to.id)}/messages`,
        { message: withAttachments(text, [{ kind: "element", ...element }]) },
      );
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  }

  const at = still?.at ?? { x: 0, y: 0, ...area };
  const box = { ...element.box, x: at.x + element.box.x, y: at.y + element.box.y };
  return (
    <div className="preview-pick" onClick={(event) => event.target === event.currentTarget && leave()}>
      <canvas
        ref={canvas}
        style={{ left: at.x, top: at.y, width: at.width, height: at.height }}
        onClick={leave}
      />
      <span
        className="preview-picked"
        style={{ left: box.x - 5, top: box.y - 5, width: box.width + 10, height: box.height + 10 }}
      />
      <form
        className="preview-ask"
        role="dialog"
        aria-label="Change this element"
        style={boxPlace(box, area)}
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            if (!(event.target instanceof HTMLTextAreaElement)) return;
            event.preventDefault();
            void send();
          }
        }}
      >
        <p title={element.source ?? element.selector}>{elementName(element)}</p>
        <textarea
          ref={field}
          aria-label="What to change"
          placeholder="Say what to change about this…"
          rows={1}
          autoFocus
          value={text}
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
        />
        <Button type="submit" variant="primary" disabled={busy}>
          Send to {to.name}
        </Button>
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
    </div>
  );
}
