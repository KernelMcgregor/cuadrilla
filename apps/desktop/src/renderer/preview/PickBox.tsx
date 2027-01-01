// What you want changed about the element picked in the preview, written beside it. The page is a
// view of its own that covers everything the window draws there, so while the box is open a still
// of the page stands in for it: taken as the element was picked, and again when the page's place
// changes size.

import { useEffect, useRef, useState } from "react";

import type { PickedElement } from "../../main/elementPick";
import type { Rect, Still } from "../../main/previews";
import { Button } from "../design/Button";
import { Dictation } from "../dictation/Dictation";
import { useDictated } from "../dictation/useDictated";
import { withAttachments } from "../session/attachments";

export interface Pick {
  element: PickedElement;
  /** Null when the page gave no image: its place stays empty. */
  still: Still | null;
  /** Where the element is in the still; null when the page at this size doesn't show it. */
  box: Rect | null;
  /** The size of the page's place in the window the still was taken for. */
  area: { width: number; height: number };
  /** The agent the words go to. */
  to: { id: string; name: string };
}

/** The box's place; the width and height are its in styles.css. */
interface Sizes {
  width: number;
  height: number;
  /** Between the element and the box, and between the box and the page's edge. */
  gap: number;
  edge: number;
  /** How far the box starts above the element beside it. */
  lift: number;
}

// The design's (screen 7), and those of a chat that is ready to test (screen 32).
export const ASKING: Sizes = { width: 322, height: 88, gap: 69, edge: 12, lift: 6 };
export const TRYING: Sizes = { width: 258, height: 107, gap: 30, edge: 1, lift: 20 };

const between = (least: number, value: number, most: number) =>
  Math.max(least, Math.min(value, most));

/** Where the box goes in an area of this size: beside the element, else under or over it. */
export function boxPlace(
  box: { x: number; y: number; width: number; height: number },
  area: { width: number; height: number },
  { width, height, gap, edge, lift }: Sizes = ASKING,
): { left: number; top: number } {
  const most = Math.max(edge, area.width - width - edge);
  const lowest = Math.max(edge, area.height - height - edge);
  const right = box.x + box.width;
  if (right + edge <= most) {
    return {
      left: Math.min(right + gap, most),
      top: between(edge, box.y - lift, lowest),
    };
  }
  const under = box.y + box.height + edge;
  return {
    left: between(edge, box.x, most),
    top: between(edge, under <= lowest ? under : box.y - height - edge, lowest),
  };
}

/** `NumberRoll · Ticker.ts:92`: the nearest component and the line that made the element. */
export function elementName({ components, source, tag, selector }: PickedElement): string {
  const line = source?.split("/").at(-1)?.replace(/^([^:]+:\d+):\d+$/, "$1");
  return [components[0] ?? `<${tag}>`, line ?? selector].join(" · ");
}

export function PickBox({
  pick,
  trying = false,
  onClose,
}: {
  pick: Pick;
  /** The chat is ready to test: the box is a comment on what you try. */
  trying?: boolean;
  onClose(): void;
}) {
  const { element, still, area, to } = pick;
  const canvas = useRef<HTMLCanvasElement>(null);
  const dictated = useDictated();
  const { box: field, dictating } = dictated;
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
    if (busy || dictating) return;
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

  const mic = <Dictation value={text} onChange={setText} {...dictated.mic} />;
  const at = still?.at ?? { x: 0, y: 0, ...area };
  // An element the page no longer shows has no outline: the box is at the page's corner.
  const { x, y, width, height } = pick.box ?? { x: 0, y: 0, width: 0, height: 0 };
  const box = { x: at.x + x, y: at.y + y, width, height };
  return (
    <div className="preview-pick" onClick={(event) => event.target === event.currentTarget && leave()}>
      {still !== null && (
        <canvas
          ref={canvas}
          style={{ left: at.x, top: at.y, width: at.width, height: at.height }}
          onClick={leave}
        />
      )}
      {pick.box !== null && (
        <span
          className="preview-picked"
          style={{ left: box.x - 5, top: box.y - 5, width: width + 10, height: height + 10 }}
        />
      )}
      <form
        className="preview-ask"
        role="dialog"
        aria-label="Change this element"
        data-trying={trying}
        style={boxPlace(box, area, trying ? TRYING : ASKING)}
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
          readOnly={dictated.writing}
          onChange={(event) => setText(event.target.value)}
        />
        {trying ? (
          <div className="preview-ask-actions">
            <Button type="submit" variant="primary" disabled={busy || dictating} title={`Send to ${to.name}`}>
              Send
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            {mic}
          </div>
        ) : (
          <div className="preview-ask-actions">
            <Button type="submit" variant="primary" disabled={busy || dictating}>
              Send to {to.name}
            </Button>
            {mic}
          </div>
        )}
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
    </div>
  );
}
