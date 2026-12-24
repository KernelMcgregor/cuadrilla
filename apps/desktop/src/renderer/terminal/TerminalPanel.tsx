// The open chat's Terminal tab: yours, not the agents' (ADR 0015). A pill per terminal of the
// chat's agents, named by what runs in it (a shell in an agent's worktree, with the chat's ports,
// or the agent's conversation taken over; both kept in the main process), and the selected one in
// xterm.js. A shell's agent can be taken over from here, and a take-over handed back. A terminal
// that asked for attention (OSC 9 or 777) is marked until it is shown. Over it, a card per server
// that runs on the chat's ports, to open in the browser or in the Preview tab.

import "@xterm/xterm/css/xterm.css";

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";

import type { TerminalInfo } from "../../main/terminals";
import { useOpenChat, type OpenChat } from "../chats/open";
import { DEFAULT_APPEARANCE, tokenColour, useAppearance, useDark } from "../design/appearance";
import { Dot } from "../design/Badge";
import { Button, IconButton } from "../design/Button";
import { Menu } from "../design/Menu";
import { Tab, Tabs } from "../design/Tabs";
import { useReveal } from "../layout/reveal";
import type { ServerView } from "../tasks/state";
import {
  closeServerCard,
  noteSelection,
  onSelectTerminal,
  openTerminal,
  selectedTerminal,
  selectTerminal,
  takeOverAgent,
  useServerCards,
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
  // Its opening and what went wrong with it are the chat's: they don't carry to another.
  return <ChatTerminals key={chat.id} chat={chat} terminals={terminals} shown={shown} />;
}

function ChatTerminals({
  chat,
  terminals,
  shown,
}: {
  chat: OpenChat;
  terminals: TerminalInfo[];
  shown: TerminalInfo | null;
}) {
  // What failed, and the terminal in front then: it goes with it.
  const [error, setError] = useState<{ on: string | null; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const front = shown?.id ?? null;

  async function run(call: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await call();
    } catch (failure) {
      setError({ on: front, text: message(failure) });
    } finally {
      setBusy(false);
    }
  }
  const open = () => void run(() => openTerminal(chat.host, () => {}, terminals.length > 0));

  const problem = (error?.on === front ? error.text : null) ?? shown?.problem ?? null;
  const failed = problem !== null && (
    <p className="terminal-error" role="alert">
      {problem}
    </p>
  );
  return (
    <div className="terminals">
      {shown === null ? (
        <div className="terminal-none">
          <Button variant="primary" disabled={busy} onClick={open}>
            Open a terminal
          </Button>
          {failed}
        </div>
      ) : (
        <>
          <div className="terminal-bar">
            <Tabs label="Terminals" className="terminal-pills">
              {terminals.map((terminal, at) => (
                <Pill
                  key={terminal.id}
                  name={named(terminals, at)}
                  terminal={terminal}
                  selected={terminal === shown}
                  // The chat's own need no name; those in another agent's worktree do.
                  owner={terminal.agentId === chat.host ? null : terminal.agentName}
                />
              ))}
              <Button variant="ghost" disabled={busy} onClick={open}>
                + New terminal
              </Button>
            </Tabs>
            {shown.kind === "takeover"
              ? !shown.exited && (
                  <Button onClick={() => void window.openfleet.terminal.handBack(shown.id)}>
                    Hand back
                  </Button>
                )
              : !busy && (
                  <Menu
                    label="Terminal actions"
                    items={[
                      [
                        `Take over ${shown.agentName}`,
                        () => void run(() => takeOverAgent(shown.agentId, () => {})),
                      ],
                    ]}
                  />
                )}
          </div>
          {failed}
          <TerminalView key={shown.id} id={shown.id} />
        </>
      )}
      <Servers chat={chat} />
      <footer className="tab-foot">
        <span>Opens in the worktree: {shown?.where ?? chat.worktree}</span>
        <span className="tab-foot-end">⌃` toggles a terminal from any tab</span>
      </footer>
    </div>
  );
}

/** The terminal's title, numbered from the second of the same one on: `zsh`, `zsh 2`. */
function named(terminals: readonly TerminalInfo[], at: number): string {
  const { title } = terminals[at];
  const before = terminals.slice(0, at).filter((other) => other.title === title).length;
  return before === 0 ? title : `${title} ${before + 1}`;
}

function Pill({
  terminal,
  name,
  selected,
  owner,
}: {
  terminal: TerminalInfo;
  name: string;
  selected: boolean;
  owner: string | null;
}) {
  const { id, attention, busy, exited, agentName } = terminal;
  return (
    <div className="terminal-pill">
      <Tab
        selected={selected}
        onClick={() => selectTerminal(id)}
        title={attention ?? `${name}, in ${agentName}'s worktree`}
      >
        {attention !== null ? (
          <Dot tone="waiting" role="img" aria-label="Needs attention" />
        ) : (
          busy && <Dot tone="working" role="img" aria-label="Running" />
        )}
        <span className="terminal-name">{name}</span>
        {owner !== null && terminal.kind === "shell" && (
          <>
            {" "}
            <span className="terminal-owner">{owner}</span>
          </>
        )}
        {exited && (
          <>
            {" "}
            <span className="terminal-owner">(exited)</span>
          </>
        )}
      </Tab>
      <IconButton
        icon="close"
        label={`Close ${name}`}
        onClick={() => void window.openfleet.terminal.close(id)}
      />
    </div>
  );
}

/** A card per server that runs on the chat's ports, to open in your browser or a Preview tab. */
function Servers({ chat }: { chat: OpenChat }) {
  const servers = useServerCards(chat.servers);
  if (servers.length === 0) return null;
  return (
    <ul className="terminal-servers" aria-label="Servers">
      {servers.map((server) => (
        <li key={server.port}>
          <Server chat={chat} server={server} />
        </li>
      ))}
    </ul>
  );
}

function Server({ chat, server }: { chat: OpenChat; server: ServerView }) {
  const reveal = useReveal();
  const [error, setError] = useState<string | null>(null);

  function run(call: Promise<unknown>, then?: () => void) {
    setError(null);
    call.then(then, (failure) => setError(message(failure)));
  }

  const starter = chat.team.find((agent) => agent.id === server.started_by)?.name;
  const whose = starter ? `${starter}'s` : server.started_by === "user" ? "Your" : "A";
  return (
    <article className="terminal-server" aria-label={`Port ${server.port}`}>
      <header>
        <Dot tone="working" />
        <strong>Port {server.port} is open</strong>
        <IconButton icon="close" label="Close this card" onClick={() => closeServerCard(server)} />
      </header>
      <p title={server.name ?? undefined}>{whose} dev server for this chat's worktree.</p>
      <div className="terminal-server-actions">
        <Button
          variant="primary"
          onClick={() => run(window.openfleet.preview.external(server.url))}
        >
          Open in browser
        </Button>
        <Button
          onClick={() =>
            run(window.openfleet.preview.open(chat.worktree, server.url), () => reveal("preview"))
          }
        >
          Show in a Preview tab
        </Button>
      </div>
      {error !== null && (
        <p className="terminal-error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

/** The terminal's text beside the window's, as designed: 12.5 px at 13. */
const TEXT = 12.5 / 13;

/** xterm.js draws outside CSS: it is given the tokens' values. */
function look() {
  const root = getComputedStyle(document.documentElement);
  const size = parseFloat(root.fontSize) || DEFAULT_APPEARANCE.textSize;
  const text = tokenColour("--text");
  const surface = tokenColour("--surface-side");
  const red = tokenColour("--failed");
  const green = tokenColour("--passed");
  const yellow = tokenColour("--waiting");
  const blue = tokenColour("--review");
  const magenta = tokenColour("--merged");
  return {
    fontFamily: root.getPropertyValue("--font-code").trim() || "monospace",
    fontSize: Math.round(size * TEXT * 10) / 10,
    lineHeight: 1.25,
    theme: {
      background: surface,
      foreground: text,
      cursor: text,
      cursorAccent: surface,
      selectionBackground: tokenColour("--surface-selected"),
      red,
      green,
      yellow,
      blue,
      magenta,
      brightBlack: tokenColour("--text-muted"),
      brightRed: red,
      brightGreen: green,
      brightYellow: yellow,
      brightBlue: blue,
      brightMagenta: magenta,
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
