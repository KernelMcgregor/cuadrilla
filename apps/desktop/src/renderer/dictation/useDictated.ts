// A text box that takes dictation: what the box and its form need to know, and what its
// microphone button (Dictation.tsx) is given.

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** A dictation's phases: its engine gets ready, it hears you, its last words come. */
export type Phase = "idle" | "connecting" | "listening" | "stopping";

export function useDictated(given?: RefObject<HTMLTextAreaElement | null>) {
  const own = useRef<HTMLTextAreaElement>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const box = given ?? own;
  return {
    /** The box's `ref`. */
    box,
    /** The box's `readOnly`: the words are being written into it. */
    writing: phase === "connecting" || phase === "listening",
    /** Words may still come: what the box holds can't be sent yet. */
    dictating: phase !== "idle",
    /** The microphone button's props. */
    mic: { box, onPhase: setPhase },
  };
}

/** Whether any of a form's boxes is dictated, and what each of them tells it with. */
export function useBoxesDictated() {
  const [active, setActive] = useState(0);
  const onDictating = useCallback((on: boolean) => setActive((now) => now + (on ? 1 : -1)), []);
  return { dictating: active > 0, onDictating };
}

/** Tells the form when its box starts and stops being dictated; a box that goes away stops. */
export function useTellDictating(dictating: boolean, onDictating: (active: boolean) => void) {
  useEffect(() => {
    if (!dictating) return;
    onDictating(true);
    return () => onDictating(false);
  }, [dictating, onDictating]);
}
