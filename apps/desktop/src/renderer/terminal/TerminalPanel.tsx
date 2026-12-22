// The open chat's Terminal tab: yours, not the agents' (ADR 0015). A tab per terminal of the
// chat's agents (a shell in an agent's worktree, with the chat's ports, or its conversation taken
// over; both kept in the main process) and the selected one in xterm.js. A shell's agent can be
// taken over from here, and a take-over handed back. A terminal that asked for attention (OSC 9
// or 777) is marked until it is shown. Above them, the servers that run on the chat's ports, to
// open in the browser or in the Preview tab.

import "@xterm/xterm/css/xterm.css";

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";

import type { TerminalInfo } from "../../main/terminals";
import { useOpenChat, type OpenChat } from "../chats/open";
import { DEFAULT_APPEARANCE, tokenColour, useAppearance, useDark } from "../design/appearance";
import { Dot } from "../design/Badge";
import { IconButton } from "../design/Button";
import { Tab, Tabs } from "../design/Tabs";
import { useReveal } from "../layout/reveal";
import {
  noteSelection,
  onSelectTerminal,
  openTerminal,
  selectedTerminal,
  selectTerminal,
  takeOverAgent,
} from "./selection";

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export function TerminalPanel() {
  const chat = useOpenChat();
  const [all, setTerminals] = useState<TerminalInfo[] | null>(null);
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

  // The chat's own: those of its agents.
  const terminals =
    all?.filter((terminal) => chat?.team.some((agent) => agent.id === terminal.agentId)) ?? null;
  const shown =
    terminals?.find((terminal) => terminal.id === selected) ?? terminals?.at(-1) ?? null;

  // The shown terminal's notice has been seen.
  useEffect(() => {
    if (shown?.attention) void window.openfleet.terminal.seen(shown.id);
  }, [shown?.id, shown?.attention]);

  if (chat === null) return <p className="placeholder">Open a chat to use its terminal.</p>;
  if (terminals === null) return null;
  if (shown === null) {
    return (
      <div className="terminals">
        <Servers chat={chat} />
        <OpenShell chat={chat} />
      </div>
    );
  }
  return (
    <div className="terminals">
      <Servers chat={chat} />
      <Tabs label="Terminals">
        {terminals.map((terminal) => (
          <div key={terminal.id} className="terminal-tab">
            <Tab
              selected={terminal === shown}
              onClick={() => selectTerminal(terminal.id)}
              title={terminal.attention ?? undefined}
            >
              {terminal.title}
              {terminal.attention !== null && (
                <Dot tone="waiting" role="img" aria-label="Needs attention" />
              )}
              {terminal.exited && <span className="exited"> (exited)</span>}
            </Tab>
            <IconButton
              icon="close"
              label={`Close the terminal of ${terminal.title}`}
              onClick={() => void window.openfleet.terminal.close(terminal.id)}
            />
          </div>
        ))}
      </Tabs>
      <Toolbar key={`bar-${shown.id}`} terminal={shown} />
      <TerminalView key={shown.id} id={shown.id} />
    </div>
  );
}

/** A shell in the chat's worktree, for a chat without a terminal open. */
function OpenShell({ chat }: { chat: OpenChat }) {
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  async function open() {
    setError(null);
    setOpening(true);
    try {
      await openTerminal(chat.host, () => {});
    } catch (failure) {
      setError(message(failure));
    } finally {
      setOpening(false);
    }
  }

  return (
    <div className="placeholder">
      <p>No terminal open in this chat. Its shells start in {chat.worktree}.</p>
      <button type="button" disabled={opening} onClick={() => void open()}>
        Open a terminal
      </button>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The servers that run on the chat's ports: each opens in your browser or a Preview tab. */
function Servers({ chat }: { chat: OpenChat }) {
  const reveal = useReveal();
  const [error, setError] = useState<string | null>(null);
  if (chat.servers.length === 0) return null;

  function run(call: Promise<unknown>, then?: () => void) {
    setError(null);
    call.then(then, (failure) => setError(message(failure)));
  }

  return (
    <section className="terminal-servers" aria-label="Servers">
      <ul>
        {chat.servers.map((server) => (
          <li key={server.port}>
            <span>
              {server.name ?? "A server"} on <code>{server.url}</code>
            </span>
            <button
              type="button"
              onClick={() => run(window.openfleet.preview.external(server.url))}
            >
              Open in browser
            </button>
            <button
              type="button"
              onClick={() =>
                run(window.openfleet.preview.open(chat.worktree, server.url), () =>
                  reveal("preview"),
                )
              }
            >
              Show in Preview
            </button>
          </li>
        ))}
      </ul>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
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

/** xterm.js draws outside CSS: it is given the tokens' values. */
function look() {
  const root = getComputedStyle(document.documentElement);
  const text = tokenColour("--text");
  return {
    fontFamily: root.getPropertyValue("--font-code").trim() || "monospace",
    fontSize: parseFloat(root.fontSize) || DEFAULT_APPEARANCE.textSize,
    theme: {
      background: tokenColour("--surface"),
      foreground: text,
      cursor: text,
      cursorAccent: tokenColour("--surface"),
      selectionBackground: tokenColour("--surface-selected"),
    },
  };
}

/** One terminal in xterm.js: what it showed so far, then what comes; keys go to its shell. */
function TerminalView({ id }: { id: string }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<{ term: Terminal; fit: FitAddon } | null>(null);
  const appearance = useAppearance();
  const dark = useDark();

  useEffect(() => {
    const api = window.openfleet.terminal;
    const term = new Terminal({
      cursorBlink: true,
      scrollback: 5000,
      // The 16 ANSI colours are made for a dark background: on a light one they get darker.
      minimumContrastRatio: 4.5,
      ...look(),
    });
    const fit = new FitAddon();
    view.current = { term, fit };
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
      view.current = null;
    };
  }, [id]);

  useEffect(() => {
    if (view.current === null) return;
    Object.assign(view.current.term.options, look());
    try {
      view.current.fit.fit(); // another text size fits other columns
    } catch {
      // Not laid out yet.
    }
  }, [appearance, dark]);

  return <div className="terminal-view" data-testid="terminal-view" ref={host} />;
}
