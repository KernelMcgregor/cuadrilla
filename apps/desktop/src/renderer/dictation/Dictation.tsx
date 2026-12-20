// Dictation into a text box (spec item 11): a microphone button that you tap to start and tap
// again to stop, or hold while you talk. The words go after what the box held, and follow what
// is said until the dictation ends; the box should be read-only meanwhile (`onActive`).
// The audio goes to the main process, which streams it to Deepgram or to whisper.cpp on this
// machine, as the settings say (ADR 0009).

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import type { DictationSetup, Engine } from "../../main/dictation";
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

/** Whether the engine chosen has what it needs: a key, or whisper.cpp and its model. */
export function isReady(setup: DictationSetup): boolean {
  return setup.engine === "deepgram"
    ? setup.hasKey
    : setup.local.server !== null && setup.local.model;
}

/** One dictation at a time: its phase, and the error of the last one. */
function useDictation(onText: (said: string) => void) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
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
      if (!isReady(await api.setup())) {
        setSettingsOpen(true);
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

  return { phase, error, settingsOpen, setSettingsOpen, start, stop };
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
        title="Dictate: tap to start and stop, or hold while you talk. Right-click for settings."
        disabled={phase === "finishing"}
        data-phase={phase}
        onPointerDown={onPointerDown}
        onMouseDown={(event) => event.preventDefault()} // the box keeps the focus
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onContextMenu={(event) => {
          event.preventDefault();
          if (phase === "idle") dictation.setSettingsOpen(true);
        }}
        // The keyboard's Enter and Space give a click without a pointer: a tap.
        onClick={(event) => {
          if (event.detail !== 0) return;
          if (phase === "idle") begin();
          else dictation.stop();
        }}
      >
        <MicIcon />
      </button>
      {dictation.settingsOpen && (
        <Settings
          onReady={() => {
            dictation.setSettingsOpen(false);
            begin();
          }}
          onCancel={() => dictation.setSettingsOpen(false)}
        />
      )}
      {dictation.error !== null && !dictation.settingsOpen && (
        <span className="error" role="alert">
          {dictation.error}{" "}
          <button type="button" className="link" onClick={() => dictation.setSettingsOpen(true)}>
            Dictation settings
          </button>
        </span>
      )}
    </span>
  );
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

/** The engine that transcribes, and what it needs: a Deepgram key, which the main process keeps
 *  encrypted in the OS keychain, or whisper.cpp on this machine and its speech model. */
function Settings({ onReady, onCancel }: { onReady(): void; onCancel(): void }) {
  const api = window.openfleet.dictation;
  const [setup, setSetup] = useState<DictationSetup | null>(null);
  const [engine, setEngine] = useState<Engine>("deepgram");
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [download, setDownload] = useState<{ received: number; total: number } | null>(null);

  async function load(first = false) {
    try {
      const next = await api.setup();
      setSetup(next);
      if (first) setEngine(next.engine);
    } catch (failure) {
      setError(message(failure));
    }
  }

  useEffect(() => {
    void load(true);
    return api.onDownload((received, total) => setDownload({ received, total }));
  }, []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  const canUseDeepgram = key.trim() !== "" || setup?.hasKey === true;
  const useDeepgram = () =>
    run(async () => {
      if (!canUseDeepgram) return;
      if (key.trim() !== "") await api.saveKey(key);
      await api.setEngine("deepgram");
      onReady();
    });
  const forget = () =>
    run(async () => {
      await api.forgetKey();
      onCancel();
    });
  const getModel = () =>
    run(async () => {
      try {
        await api.downloadModel();
      } finally {
        setDownload(null);
      }
      await load();
    });
  const useLocal = () =>
    run(async () => {
      await api.setEngine("local");
      onReady();
    });

  // Inside a composer's form: Enter saves the key rather than sending the message, and Escape
  // closes this rather than a dialog around it.
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      if (event.target.type === "password") void useDeepgram();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      onCancel();
    }
  }

  const local = setup?.local;
  return (
    <span
      className="dictation-settings"
      role="group"
      aria-label="Dictation settings"
      onKeyDown={onKeyDown}
    >
      <span className="engines" role="radiogroup" aria-label="Dictation engine">
        <label>
          <input
            type="radio"
            checked={engine === "deepgram"}
            onChange={() => setEngine("deepgram")}
          />{" "}
          Deepgram
        </label>
        <label>
          <input type="radio" checked={engine === "local"} onChange={() => setEngine("local")} />{" "}
          On this machine
        </label>
      </span>
      {engine === "deepgram" ? (
        <>
          <span>
            Dictation sends what you say to Deepgram.{" "}
            {setup?.hasKey
              ? "A key is kept; paste another to replace it."
              : "Paste a Deepgram API key: it is kept in the system keychain."}
          </span>
          <input
            type="password"
            aria-label="Deepgram API key"
            autoComplete="off"
            autoFocus
            value={key}
            onChange={(event) => setKey(event.target.value)}
          />
          <button type="button" disabled={!canUseDeepgram || busy} onClick={() => void useDeepgram()}>
            Save and dictate
          </button>
          <button type="button" onClick={() => void forget()}>
            Forget key
          </button>
        </>
      ) : (
        <>
          <span>
            whisper.cpp turns what you say into text on this machine: nothing leaves it, and no
            key is needed.
          </span>
          {local !== undefined && local.server === null && (
            <span>
              Install whisper.cpp so that <code>whisper-server</code> is on the PATH, with{" "}
              <code>brew install whisper-cpp</code>.{" "}
              <button type="button" onClick={() => void load()}>
                Check again
              </button>
            </span>
          )}
          {local !== undefined && !local.model && download === null && (
            <button type="button" disabled={busy} onClick={() => void getModel()}>
              Download the speech model ({megabytes(local.modelBytes)})
            </button>
          )}
          {download !== null && (
            <span role="status">
              Downloading the speech model: {Math.floor((100 * download.received) / download.total)}%
            </span>
          )}
          <button
            type="button"
            disabled={busy || setup === null || !isReady({ ...setup, engine: "local" })}
            onClick={() => void useLocal()}
          >
            Dictate on this machine
          </button>
        </>
      )}
      <button type="button" onClick={onCancel}>
        Cancel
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
