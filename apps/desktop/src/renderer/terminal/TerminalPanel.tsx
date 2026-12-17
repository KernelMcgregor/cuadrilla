// The Terminal panel: a tab per open terminal (a shell in an agent's worktree, or its
// conversation taken over; both kept in the main process) and the selected one in xterm.js. A
// shell's agent can be taken over from here, and a take-over handed back. A terminal that asked
// for attention (OSC 9 or 777) is marked until it is shown.

import "@xterm/xterm/css/xterm.css";

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";

import type { TerminalInfo } from "../../main/terminals";
import {
  noteSelection,
  onSelectTerminal,
  selectedTerminal,
  selectTerminal,
  takeOverAgent,
} from "./selection";

export function TerminalPanel() {
  const [terminals, setTerminals] = useState<TerminalInfo[] | null>(null);
  const [selected, setSelected] = useState(selectedTerminal);

  useEffect(() => {
    const api = window.openfleet.terminal;
    const unsubscribe = api.onChanged(setTerminals);
    api.list().then((list) => setTerminals((seen) => seen ?? list));
    const unselect = onSelectTerminal(setSelected);
    return () => {
      unsubscribe();
      unselect();
    };
  }, []);

  const shown =
    terminals?.find((terminal) => terminal.id === selected) ?? terminals?.at(-1) ?? null;

  // The shown terminal's notice has been seen.
  useEffect(() => {
    if (shown?.attention) void window.openfleet.terminal.seen(shown.id);
  }, [shown?.id, shown?.attention]);

  if (terminals === null) return null;
  if (shown === null) {
    return (
      <p className="placeholder">
        No terminal open. Choose "Open terminal" in an agent's menu in Tasks.
      </p>
    );
  }
  return (
    <div className="terminals">
      <div className="terminal-tabs" role="tablist" aria-label="Terminals">
        {terminals.map((terminal) => (
          <div key={terminal.id} className="terminal-tab" data-selected={terminal === shown}>
            <button
              type="button"
              role="tab"
              aria-selected={terminal === shown}
              onClick={() => selectTerminal(terminal.id)}
              title={terminal.attention ?? undefined}
            >
              {terminal.title}
              {terminal.attention !== null && (
                <span className="attention" aria-label="Needs attention" />
              )}
              {terminal.exited && <span className="exited"> (exited)</span>}
            </button>
            <button
              type="button"
              className="close"
              aria-label={`Close the terminal of ${terminal.title}`}
              onClick={() => void window.openfleet.terminal.close(terminal.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      <Toolbar key={`bar-${shown.id}`} terminal={shown} />
      <TerminalView key={shown.id} id={shown.id} />
    </div>
  );
}

/** Take the shown shell's agent over, or hand a take-over back; and what went wrong. */
function Toolbar({ terminal }: { terminal: TerminalInfo }) {
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const api = window.openfleet.terminal;

  async function takeOver() {
    setError(null);
    setAsking(true);
    try {
      await takeOverAgent(terminal.agentId, () => {});
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setAsking(false);
    }
  }

  const problem = error ?? terminal.problem;
  return (
    <div className="terminal-bar">
      {terminal.kind === "shell" ? (
        <button
          type="button"
          disabled={asking}
          onClick={() => void takeOver()}
          title="Continue the agent's conversation here; its turns wait until you hand back"
        >
          Take over
        </button>
      ) : (
        !terminal.exited && (
          <button type="button" onClick={() => void api.handBack(terminal.id)}>
            Hand back
          </button>
        )
      )}
      {problem !== null && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

/** One terminal in xterm.js: what it showed so far, then what comes; keys go to its shell. */
function TerminalView({ id }: { id: string }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const api = window.openfleet.terminal;
    const term = new Terminal({ cursorBlink: true, fontSize: 13, scrollback: 5000 });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current!);
    // Output pushed before the scrollback arrives is part of it: main appends each chunk to the
    // scrollback and pushes it in one synchronous step, and its messages to this window keep
    // their order, the reply to `attach` included.
    let ready = false;
    const stopData = api.onData((from, chunk) => {
      if (from === id && ready) term.write(chunk);
    });
    let gone = false;
    api.attach(id).then((scrollback) => {
      if (gone) return;
      term.write(scrollback);
      ready = true;
    });
    const input = term.onData((data) => api.write(id, data));
    const sized = term.onResize(({ cols, rows }) => api.resize(id, cols, rows));
    // The selection stays noted when the view closes, for the Session composer to attach.
    const selecting = term.onSelectionChange(() => noteSelection(id, term.getSelection()));
    const refit = () => {
      try {
        fit.fit();
      } catch {
        // Not laid out yet.
      }
    };
    refit();
    api.resize(id, term.cols, term.rows);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(refit);
    observer?.observe(host.current!);
    term.focus();
    return () => {
      gone = true;
      observer?.disconnect();
      stopData();
      input.dispose();
      sized.dispose();
      selecting.dispose();
      term.dispose();
    };
  }, [id]);

  return <div className="terminal-view" data-testid="terminal-view" ref={host} />;
}
