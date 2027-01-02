// The guide over the first chat: the window dims but for what the step is about, with the step's
// card under it. Both move to the next step's place. It can be skipped, with its link or Escape.

import { useEffect, useId, useLayoutEffect, useState } from "react";

import { Button } from "../design/Button";
import { wordOf } from "../design/glossary";
import { Term } from "../design/Term";
import { useModal } from "../design/useModal";
import type { Guided } from "../layout/model";
import { stepsFor, type About, type GuideStep } from "./steps";

/** As the design draws the card: from the light around what it is about. */
const CARD_WIDTH = 396;
const CARD_LEFT = 38;
const CARD_GAP = 14;
const EDGE = 16;

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

function placeOf(step: GuideStep): Box | null {
  const target = [...step.at, "#tab-chat"]
    .map((each) => document.querySelector(each))
    .find((each) => each !== null);
  if (!target) return null;
  const { left, top, width, height } = target.getBoundingClientRect();
  // A tab is as high as its bar, and its text begins at its edge.
  const [x, y, right, bottom] = target.role === "tab" ? [12, -5, 4, -2] : [8, 4, 8, 4];
  return { left: left - x, top: top - y, width: width + x + right, height: height + y + bottom };
}

const same = (a: Box | null, b: Box | null) => JSON.stringify(a) === JSON.stringify(b);

export function Guide({
  at,
  about,
  onStep,
}: {
  /** The step, from 0. */
  at: number;
  about: About;
  onStep(guided: Guided): void;
}) {
  const steps = stepsFor(about);
  const step = steps[at];
  const titleId = useId();
  const textId = useId();
  const modal = useModal(() => onStep("done"));
  const [place, setPlace] = useState<Box | null>(null);
  const [, setResized] = useState(0);

  // After every render of the tabs: one may come, or move, while the step shows.
  useLayoutEffect(() => {
    const next = placeOf(step);
    if (!same(place, next)) setPlace(next);
  });
  useEffect(() => {
    const again = () => setResized((count) => count + 1);
    window.addEventListener("resize", again);
    return () => window.removeEventListener("resize", again);
  }, []);
  // The next step is read out: its card takes the focus.
  const card = modal.ref;
  useEffect(() => card.current?.focus(), [card, at]);

  const left = Math.max(
    EDGE,
    Math.min((place?.left ?? 0) - CARD_LEFT, window.innerWidth - CARD_WIDTH - EDGE),
  );
  return (
    <div
      className="guide"
      onMouseDown={(event) => {
        // A click on the dimmed window would take the focus, and Escape with it, from the card.
        if (!card.current?.contains(event.target as Node)) event.preventDefault();
      }}
    >
      {place !== null && <div className="guide-light" style={place} />}
      <div
        {...modal}
        className="guide-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={textId}
        style={{ left, top: (place?.top ?? 0) + (place?.height ?? 0) + CARD_GAP, width: CARD_WIDTH }}
      >
        <header>
          <span>
            {at + 1} of {steps.length}
          </span>
          <span className="guide-dots" aria-hidden>
            {steps.map((each, n) => (
              <i key={each.title} data-at={n === at} data-past={n < at} />
            ))}
          </span>
          <Button variant="link" onClick={() => onStep("done")}>
            Skip the guide
          </Button>
        </header>
        <h2 id={titleId}>{step.title}</h2>
        <div id={textId}>
          <p>{inWords(step.text)}</p>
          <p className="guide-aside">{inWords(step.aside)}</p>
        </div>
        <footer>
          {at > 0 && <Button onClick={() => onStep(at - 1)}>Back</Button>}
          {at + 1 < steps.length ? (
            <Button variant="primary" onClick={() => onStep(at + 1)}>
              Next: {steps[at + 1].next}
            </Button>
          ) : (
            <Button variant="primary" onClick={() => onStep("done")}>
              Got it
            </Button>
          )}
        </footer>
      </div>
    </div>
  );
}

/** A step's text with its strong words and those the glossary explains. */
const inWords = (text: string) =>
  text.split(/(\*\*[^*]+\*\*|\[[^\]]+\])/).map((part, n) => {
    if (part.startsWith("**")) return <strong key={n}>{part.slice(2, -2)}</strong>;
    if (!part.startsWith("[")) return part;
    const word = part.slice(1, -1);
    return (
      <Term key={n} word={wordOf(word)}>
        {word}
      </Term>
    );
  });
