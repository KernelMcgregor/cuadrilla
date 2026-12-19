// Dictation into a text box (spec item 11): a microphone button that you tap to start and tap
// again to stop, or hold while you talk. The words go after what the box held, and follow what
// is said until the dictation ends; the box should be read-only meanwhile (`onActive`).
// The audio goes to the main process, which streams it to Deepgram (ADR 0009).

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { startCapture, type Capture } from "./capture";

/** Held at least this long, the button talks while held; shorter, it is a tap. */
export const HOLD_MS = 300;

type Phase = "idle" | "starting" | "listening" | "finishing";

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

/** What the box holds with `said` after what it held: a space between, if none ends it. */
export function joinSpoken(before: string, said: string): string {
  if (said === "") return before;
  if (before === "" || /\s$/.test(before)) return before + said;
  return `${before} ${said}`;
}

/** One dictation at a time: its phase, and the error of the last one. */
function useDictation(onText: (said: string) => void) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [needsKey, setNeedsKey] = useState(false);
  const phaseNow = useRef<Phase>("idle");
  const id = useRef<string | null>(null);
  const capture = useRef<Capture | null>(null);
  const stopWanted = useRef(false);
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

  useEffect(() => {
    const api = window.openfleet.dictation;
    const stopText = api.onText((from, text) => {
      if (from === id.current) told.current(text);
    });
    const stopEnded = api.onEnded((from, failure) => {
      if (from !== id.current) return;
      id.current = null;
      release();
      move("idle");
      if (failure !== null) setError(failure);
    });
    return () => {
      stopText();
      stopEnded();
      release();
      if (id.current !== null) api.stop(id.current);
      id.current = null;
    };
  }, []);

  function stop() {
    if (phaseNow.current === "starting") {
      stopWanted.current = true;
      return;
    }
    if (phaseNow.current !== "listening") return;
    release();
    if (id.current !== null) window.openfleet.dictation.stop(id.current);
    move("finishing");
  }

  async function start() {
    if (phaseNow.current !== "idle") return;
    const api = window.openfleet.dictation;
    setError(null);
    stopWanted.current = false;
    move("starting");
    try {
      if (!(await api.hasKey())) {
        setNeedsKey(true);
        move("idle");
        return;
      }
      id.current = await api.start();
      const started = id.current;
      capture.current = await startCapture((pcm) => api.audio(started, pcm));
      move("listening");
      if (stopWanted.current) stop();
    } catch (failure) {
      release();
      if (id.current !== null) api.stop(id.current);
      id.current = null;
      move("idle");
      setError(message(failure));
    }
  }

  async function saveKey(key: string) {
    await window.openfleet.dictation.saveKey(key);
    setNeedsKey(false);
  }

  return { phase, error, needsKey, setNeedsKey, start, stop, saveKey };
}

const LABELS: Record<Phase, string> = {
  idle: "Dictate",
  starting: "Starting dictation",
  listening: "Stop dictating",
  finishing: "Finishing dictation",
};

export function Dictation({
  value,
  onChange,
  onActive,
}: {
  value: string;
  onChange(text: string): void;
  /** Whether a dictation is writing into the box, which should not be edited meanwhile. */
  onActive?(active: boolean): void;
}) {
  const before = useRef(value);
  const latest = useRef(value);
  latest.current = value;
  const dictation = useDictation((said) => onChange(joinSpoken(before.current, said)));
  const { phase } = dictation;
  // A press that started a dictation: released after HOLD_MS, it was push-to-talk.
  const pressed = useRef<number | null>(null);

  const active = phase !== "idle";
  useEffect(() => onActive?.(active), [active]);

  function begin() {
    before.current = latest.current;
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
    if (pressed.current !== null && Date.now() - pressed.current >= HOLD_MS) dictation.stop();
    pressed.current = null;
  }

  return (
    <span className="dictation">
      <button
        type="button"
        className="mic"
        aria-label={LABELS[phase]}
        aria-pressed={phase === "listening" || phase === "starting"}
        title="Dictate: tap to start and stop, or hold while you talk"
        disabled={phase === "finishing"}
        data-phase={phase}
        onPointerDown={onPointerDown}
        onMouseDown={(event) => event.preventDefault()} // the box keeps the focus
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        // The keyboard's Enter and Space give a click without a pointer: a tap.
        onClick={(event) => {
          if (event.detail !== 0) return;
          if (phase === "idle") begin();
          else dictation.stop();
        }}
      >
        <MicIcon />
      </button>
      {dictation.needsKey && (
        <KeyForm
          onSave={async (key) => {
            await dictation.saveKey(key);
            begin();
          }}
          onCancel={() => dictation.setNeedsKey(false)}
        />
      )}
      {dictation.error !== null && !dictation.needsKey && (
        <span className="error" role="alert">
          {dictation.error}{" "}
          <button type="button" className="link" onClick={() => dictation.setNeedsKey(true)}>
            Change key
          </button>
        </span>
      )}
    </span>
  );
}

/** Asks for the Deepgram key, which the main process keeps encrypted in the OS keychain. */
function KeyForm({ onSave, onCancel }: { onSave(key: string): Promise<void>; onCancel(): void }) {
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (key.trim() === "" || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(key);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setSaving(false);
    }
  }

  async function forget() {
    setError(null);
    try {
      await window.openfleet.dictation.forgetKey();
      onCancel();
    } catch (failure) {
      setError(message(failure));
    }
  }

  // Inside a composer's form: Enter saves the key rather than sending the message, and Escape
  // closes this rather than a dialog around it.
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      void save();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      onCancel();
    }
  }

  return (
    <span className="dictation-key" role="group" aria-label="Deepgram API key">
      <span>
        Dictation sends what you say to Deepgram. Paste a Deepgram API key: it is kept in the
        system keychain.
      </span>
      <input
        type="password"
        aria-label="Deepgram API key"
        autoComplete="off"
        autoFocus
        value={key}
        onChange={(event) => setKey(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <button type="button" disabled={key.trim() === "" || saving} onClick={() => void save()}>
        Save and dictate
      </button>
      <button type="button" onClick={onCancel}>
        Cancel
      </button>
      <button type="button" onClick={() => void forget()}>
        Forget key
      </button>
      {error !== null && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}

function MicIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5" />
      <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2.5" strokeLinecap="round" />
    </svg>
  );
}
