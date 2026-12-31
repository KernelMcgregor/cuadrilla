// A drawn diagram: its page in a frame that can run its own scripts and nothing else
// (main/diagrams.ts says what it may do). A link in it is asked about here before the browser opens it.

import { useEffect, useRef, useState } from "react";

import type { DiagramRef } from "../../main/diagrams";
import { problem } from "../chats/api";
import { useDark } from "../design/appearance";
import { Button } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { type Diagram, frameAddress, linkAsked, partPicked, type Tone } from "./diagrams";

/** What the app shows of a drawing, beside what the page does by itself. */
export interface Shown {
  /** The picked part's id. */
  picked: string | null;
  /** The parts and the frames that are left out. */
  leaves: { parts: string[]; frames: string[] };
  /** The frames' colours, by their labels. */
  tones: ReadonlyMap<string, Tone>;
}

export function DiagramFrame({
  of,
  diagram,
  shown,
  onPick,
}: {
  of: DiagramRef;
  diagram: Diagram;
  shown?: Shown;
  /** A part was picked in the page; null: none is any more. */
  onPick?(id: string | null): void;
}) {
  const dark = useDark();
  const { kind, owner, name } = of;
  const drawn = `${kind}/${owner}/${name}@${diagram.drawn_at}`;
  /** The page that is there to show, or why it isn't. */
  const [ready, setReady] = useState<{ drawn: string; error: string | null } | null>(null);
  const [tries, setTries] = useState(0);
  const [link, setLink] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    let current = true;
    window.openfleet.diagram.prepare({ kind, owner, name }).then(
      () => current && setReady({ drawn, error: null }),
      (failure) => current && setReady({ drawn, error: problem(failure) }),
    );
    return () => {
      current = false;
    };
  }, [kind, owner, name, drawn, tries]);

  // The page is of no origin, so it is told whatever its own is: nothing here is a secret.
  const send = (message: object) => frame.current?.contentWindow?.postMessage(message, "*");
  const looks =
    shown === undefined
      ? null
      : JSON.stringify({
          diagramLeaves: shown.leaves,
          diagramTones: Object.fromEntries([...shown.tones].map(([name, tone]) => [name, tone[dark ? 1 : 0]])),
        });
  const picked = shown?.picked ?? null;
  /** What the page said is picked: it isn't told what it told, which may be old by then. */
  const heard = useRef<string | null>(null);
  const latest = useRef({ looks, picked, onPick });
  latest.current = { looks, picked, onPick };
  useEffect(() => {
    if (looks !== null) send(JSON.parse(looks));
  }, [looks]);
  useEffect(() => {
    if (picked === heard.current) return;
    heard.current = picked;
    send({ diagramPick: picked });
  }, [picked]);

  useEffect(() => {
    const hear = (event: MessageEvent) => {
      if (frame.current === null || event.source !== frame.current.contentWindow) return;
      const { looks, picked, onPick } = latest.current;
      if ((event.data as { diagramReady?: unknown } | null)?.diagramReady === true) {
        heard.current = null;
        if (looks !== null) send({ ...JSON.parse(looks), diagramPick: picked });
      }
      const part = partPicked(event.data);
      if (part !== undefined) {
        heard.current = part;
        onPick?.(part);
      }
      const asked = linkAsked(event.data);
      if (asked !== null) setLink(asked);
    };
    window.addEventListener("message", hear);
    return () => window.removeEventListener("message", hear);
  }, []);

  if (ready === null || ready.drawn !== drawn) return <p className="tab-empty">Drawing the diagram…</p>;
  if (ready.error !== null) {
    return (
      <p className="tab-empty error" role="alert">
        {ready.error}
        <Button onClick={() => setTries(tries + 1)}>Try again</Button>
      </p>
    );
  }
  return (
    <>
      <iframe
        ref={frame}
        className="diagram-frame"
        title={diagram.title}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        src={frameAddress(of, dark, diagram.drawn_at)}
      />
      {link !== null && (
        <Dialog title="Open this link in your browser?" onClose={() => setLink(null)}>
          <div className="chat-dialog">
            <p className="diagram-link">
              <code>{link}</code>
            </p>
            <div className="buttons">
              <Button onClick={() => setLink(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() => {
                  window.open(link, "_blank", "noopener,noreferrer");
                  setLink(null);
                }}
              >
                Open
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
