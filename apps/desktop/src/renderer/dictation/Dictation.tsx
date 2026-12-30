// Dictation into a text box (spec item 11): a microphone button that you click to start and click
// again to stop (or Escape), or hold while you talk. The words go where the cursor is and follow
// what is said, with your voice as a waveform beside the button. The audio goes to the main
// process, which gives it to the engine chosen in Settings > Dictation (ADR 0034); there is
// nothing to set up here, and what goes wrong is one line with a link to where it is put right.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";

import type { Fix } from "../../main/dictation";
import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import { useOpenSettings } from "../layout/reveal";
import { mac } from "../palette/keys";
import { startCapture, type Capture } from "./capture";
import type { Phase } from "./useDictated";
import { BARS, Waveform } from "./Waveform";
import { placeAt, placeIn, say, type Spoken, textOf } from "./words";

/** Held at least this long, the button talks while held; shorter, it is a click. */
export const HOLD_MS = 300;

interface Problem {
  text: string;
  fix: Fix | null;
}

/** What went wrong with the microphone, or with anything else. */
function problemOf(failure: unknown): Problem {
  const name = (failure as { name?: unknown } | null)?.name;
  if (name === "NotAllowedError") {
    return { text: "cuadrilla may not use the microphone.", fix: "microphone" };
  }
  if (name === "NotFoundError") return { text: "No microphone was found.", fix: null };
  return { text: failure instanceof Error ? failure.message : String(failure), fix: "settings" };
}

/** Gives up the window's dictation, wherever its box is: the main process ends it when another
 *  box starts one. */
let giveUp: (() => void) | null = null;

/** One dictation at a time: its phase, the levels of the voice, and what stopped the last one. */
function useDictation(onText: (said: string) => void) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [levels, setLevels] = useState<number[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const phaseNow = useRef<Phase>("idle");
  const id = useRef<string | null>(null);
  const capture = useRef<Capture | null>(null);
  /** Bumped by each start and end: what an earlier one still waits for is no longer wanted. */
  const attempt = useRef(0);
  /** Let go while it connects: it ends once its engine is ready, without the microphone. Not
   *  before, since the system may be asking for its permission meanwhile. */
  const unheld = useRef(false);
  const told = useRef(onText);
  told.current = onText;

  const move = (next: Phase) => {
    phaseNow.current = next;
    setPhase(next);
  };
  const release = () => {
    capture.current?.stop();
    capture.current = null;
  };
  // One function for the component's life: `giveUp` is compared with it.
  const { current: reset } = useRef(() => {
    attempt.current++;
    id.current = null;
    if (giveUp === reset) giveUp = null;
    release();
    move("idle");
  });

  useEffect(() => {
    const api = window.openfleet.dictation;
    const stopText = api.onText((from, text) => {
      if (from === id.current) told.current(text);
    });
    const stopEnded = api.onEnded((from, failure) => {
      if (from !== id.current) return;
      reset();
      if (failure !== null) setProblem({ text: failure, fix: "settings" });
    });
    return () => {
      stopText();
      stopEnded();
      attempt.current++;
      if (giveUp === reset) giveUp = null;
      release();
      if (id.current !== null) api.stop(id.current);
      else if (phaseNow.current === "connecting") api.cancel();
      id.current = null;
    };
  }, []);

  function stop() {
    const api = window.openfleet.dictation;
    if (phaseNow.current === "connecting") {
      // Nothing was heard yet.
      reset();
      api.cancel();
    } else if (phaseNow.current === "listening") {
      release();
      if (id.current !== null) api.stop(id.current);
      move("stopping");
      // Its last words come even if another box starts.
      if (giveUp === reset) giveUp = null;
    }
  }

  function letGo() {
    if (phaseNow.current === "connecting") unheld.current = true;
    else stop();
  }

  async function start() {
    if (phaseNow.current !== "idle") return;
    const api = window.openfleet.dictation;
    giveUp?.();
    giveUp = reset;
    const mine = ++attempt.current;
    unheld.current = false;
    setProblem(null);
    setLevels([]);
    move("connecting");
    try {
      const started = await api.start();
      if (attempt.current !== mine) return;
      if ("error" in started) {
        reset();
        setProblem({ text: started.error, fix: started.fix });
        return;
      }
      if (unheld.current) return stop();
      id.current = started.id;
      const captured = await startCapture(
        (pcm) => api.audio(started.id, pcm),
        (level) => setLevels((last) => [...last, level].slice(-BARS)),
      );
      if (attempt.current !== mine) return captured.stop();
      capture.current = captured;
      move("listening");
    } catch (failure) {
      if (attempt.current !== mine) return;
      reset();
      api.cancel();
      setProblem(problemOf(failure));
    }
  }

  return { phase, levels, problem, start, stop, letGo };
}

const LABELS: Record<Phase, string> = {
  idle: "Dictate",
  connecting: "Cancel dictation",
  listening: "Stop dictating",
  stopping: "Finishing dictation",
};

export function Dictation({
  value,
  onChange,
  box,
  onPhase,
}: {
  value: string;
  onChange(text: string): void;
  /** Its text box (useDictated.ts). */
  box: RefObject<HTMLTextAreaElement | null>;
  /** The box is read-only until the dictation stops, and is not sent until its last words came. */
  onPhase(phase: Phase): void;
}) {
  const latest = useRef(value);
  latest.current = value;
  const spoken = useRef<Spoken | null>(null);
  /** The caret to set once the box has the words: a value set from here moves it to the end. */
  const caret = useRef<number | null>(null);
  // Before the first focus a box has no cursor of the user's: the words go at the end.
  const visited = useRef(false);
  // A press that started a dictation: released after HOLD_MS, it was push-to-talk.
  const pressed = useRef<number | null>(null);
  const openSettings = useOpenSettings();

  const dictation = useDictation((said) => {
    const last = spoken.current;
    if (last === null) return;
    // Once it stops the box is yours again: the last words go where the others are now.
    const editable = dictation.phase === "stopping";
    const place = editable ? placeIn(latest.current, last) : last;
    spoken.current = place && say(place, said);
    if (place === null || spoken.current === null) return;
    const { before, words } = spoken.current;
    const at = box.current?.selectionStart ?? 0;
    if (!editable || at === before.length + place.words.length) {
      caret.current = before.length + words.length;
    } else {
      caret.current = at <= before.length ? at : at + words.length - place.words.length;
    }
    const text = textOf(spoken.current);
    if (text === latest.current) caret.current = null; // no change to set it after
    latest.current = text;
    onChange(text);
  });
  const { phase, problem } = dictation;

  useLayoutEffect(() => {
    if (caret.current !== null) box.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [value]);

  useEffect(() => {
    const field = box.current;
    if (field === null) return;
    const visit = () => (visited.current = true);
    if (document.activeElement === field) visit();
    field.addEventListener("focus", visit);
    return () => field.removeEventListener("focus", visit);
  }, []);

  useEffect(() => onPhase(phase), [phase]);
  useEffect(() => () => onPhase("idle"), []);

  const heard = phase === "connecting" || phase === "listening";
  useEffect(() => {
    if (!heard) return;
    // Before anything else has it: Escape would close a dialog around the box.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dictation.stop();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [heard]);

  function begin() {
    const text = latest.current;
    const field = visited.current ? box.current : null;
    spoken.current = placeAt(
      text,
      field?.selectionStart ?? text.length,
      field?.selectionEnd ?? text.length,
    );
    void dictation.start();
  }

  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (phase === "idle") {
      pressed.current = Date.now();
      begin();
    } else {
      pressed.current = null;
      dictation.stop();
    }
  }

  function onPointerUp() {
    if (pressed.current !== null && Date.now() - pressed.current >= HOLD_MS) dictation.letGo();
    pressed.current = null;
  }

  return (
    <span className="dictation" data-phase={phase}>
      {phase === "listening" && <Waveform levels={dictation.levels} />}
      {heard && (
        <span className="dictation-phase" role="status">
          {phase === "connecting" ? "Connecting…" : "Listening"}
        </span>
      )}
      <button
        type="button"
        className="mic"
        aria-label={LABELS[phase]}
        aria-pressed={heard}
        title="Dictate: click to start and stop, or hold while you talk"
        disabled={phase === "stopping"}
        data-phase={phase}
        onPointerDown={onPointerDown}
        onMouseDown={(event) => event.preventDefault()} // the box keeps the focus
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        // The keyboard's Enter and Space give a click without a pointer.
        onClick={(event) => {
          if (event.detail !== 0) return;
          if (phase === "idle") begin();
          else dictation.stop();
        }}
      >
        <Icon name="mic" />
      </button>
      {problem !== null && (
        <span className="error" role="alert">
          {problem.text}{" "}
          {problem.fix === "settings" ? (
            <Button variant="link" onClick={() => openSettings("Dictation")}>
              Dictation settings
            </Button>
          ) : (
            problem.fix !== null &&
            mac() && (
              <Button
                variant="link"
                onClick={() => void window.openfleet.dictation.openSystem(problem.fix!)}
              >
                Open System Settings
              </Button>
            )
          )}
        </span>
      )}
    </span>
  );
}
