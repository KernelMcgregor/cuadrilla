// The open chat's Terminal tab: yours, not the agents' (ADR 0015). A pill per terminal of the
// chat's agents, named by what runs in it (a shell in an agent's worktree, with the chat's ports,
// or the agent's conversation taken over; both kept in the main process), and the selected one in
// xterm.js. A shell's agent can be taken over from here, and a take-over handed back. A terminal
// that asked for attention (OSC 9 or 777) is marked until it is shown. Over it, a card per server
// that runs on the chat's ports, to open in the browser or in the Preview tab. The project's run
// commands have one pill, and show side by side (RunPanes.tsx, docs/design/33).

import { useEffect, useState } from "react";

import type { TerminalInfo } from "../../main/terminals";
import { useShortener } from "../chat/paths";
import { NoChat } from "../chats/NoChat";
import { useOpenChat, type OpenChat } from "../chats/open";
import { serverName } from "../chats/servers";
import { Dot } from "../design/Badge";
import { Button, IconButton } from "../design/Button";
import { Rows } from "../design/List";
import { Menu, type MenuItem } from "../design/Menu";
import { Tab, Tabs } from "../design/Tabs";
import { Term } from "../design/Term";
import { useOpenSettings, useReveal } from "../layout/reveal";
import { useRunCommands } from "../runs/runs";
import type { ServerView } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { shownName } from "../team/team";
import { RunPanes } from "./RunPanes";
import { TerminalView } from "./TerminalView";
import {
  closeServerCard,
  onSelectTerminal,
  openTerminal,
  runsOf,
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
    all?.flatMap((terminal) => {
      const agent = chat?.team.find(({ id }) => id === terminal.agentId);
      return chat && agent ? [calledAs(terminal, shownName(agent, chat.id))] : [];
    }) ?? null;
  const shells = terminals?.filter((terminal) => terminal.kind !== "run") ?? [];
  // The run commands, when they were picked or nothing else is open and they run.
  const running =
    chat !== null &&
    (selected === runsOf(chat.id) || (shells.length === 0 && terminals?.length !== 0));
  const shown = running
    ? null
    : (shells.find((terminal) => terminal.id === selected) ?? shells.at(-1) ?? null);

  // The shown terminal's notice has been seen.
  useEffect(() => {
    if (shown?.attention) void window.openfleet.terminal.seen(shown.id);
  }, [shown?.id, shown?.attention]);

  if (chat === null) return <NoChat>A chat's terminals show here.</NoChat>;
  if (terminals === null) return null;
  // Its opening and what went wrong with it are the chat's: they don't carry to another.
  return (
    <ChatTerminals
      key={chat.id}
      chat={chat}
      terminals={shells}
      commands={terminals.filter((terminal) => terminal.kind === "run")}
      running={running}
      shown={shown}
    />
  );
}

/** The terminal with its agent called `name`, also in a take-over's title. */
const calledAs = (terminal: TerminalInfo, name: string): TerminalInfo => ({
  ...terminal,
  agentName: name,
  title: terminal.kind === "takeover" ? `${name} (take-over)` : terminal.title,
});

function ChatTerminals({
  chat,
  terminals,
  commands,
  running,
  shown,
}: {
  chat: OpenChat;
  /** Its shells and take-overs. */
  terminals: TerminalInfo[];
  /** The terminals of its run commands. */
  commands: TerminalInfo[];
  /** The run commands are in front, rather than `shown`. */
  running: boolean;
  shown: TerminalInfo | null;
}) {
  const { starts, state } = useLiveState();
  const shorten = useShortener(state);
  const where = shown?.where ?? chat.worktree;
  const { runs, error: unread } = useRunCommands(chat.project, starts);
  const openSettings = useOpenSettings();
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
  const open = (repo: string | null = null) =>
    void run(() => openTerminal(chat.host, () => {}, terminals.length > 0 || repo !== null, repo));
  const showRuns = () => selectTerminal(runsOf(chat.id));
  const hasRuns = commands.length > 0 || (runs !== null && runs.commands.length > 0);
  // Until they are confirmed, they are offered where nothing else is, and in a shell's menu.
  const pill = running || commands.length > 0 || (runs?.confirmed === true && hasRuns);
  const alive = commands.some((terminal) => !terminal.exited);

  const problem = (error?.on === front ? error.text : null) ?? shown?.problem ?? null;
  const failed = problem !== null && (
    <p className="terminal-error" role="alert">
      {problem}
    </p>
  );
  return (
    <div className="terminals">
      {shown === null && !running ? (
        <div className="terminal-none">
          <Button variant="primary" disabled={busy} onClick={() => open()}>
            Open a terminal
          </Button>
          {hasRuns && <Button onClick={showRuns}>Run commands</Button>}
          {failed}
        </div>
      ) : (
        <>
          <div className="terminal-bar">
            <Tabs label="Terminals" className="terminal-pills">
              {pill && (
                <div className="terminal-pill" data-runs>
                  <Tab selected={running} onClick={showRuns}>
                    {alive && <Dot tone="working" role="img" aria-label="Running" />}
                    <span className="terminal-name">Run commands</span>
                  </Tab>
                  {commands.length > 0 && (
                    <IconButton
                      icon="close"
                      label="Stop the run commands"
                      onClick={() => {
                        for (const { id } of commands) void window.openfleet.terminal.close(id);
                      }}
                    />
                  )}
                </div>
              )}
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
              {chat.repos.length > 0 ? (
                <Menu
                  label="New terminal"
                  text="+ New terminal"
                  disabled={busy}
                  items={[
                    ...chat.repos.map(({ name }): MenuItem => [name, () => open(name)]),
                    ["The whole folder", () => open()],
                  ]}
                />
              ) : (
                <Button variant="ghost" disabled={busy} onClick={() => open()}>
                  + New terminal
                </Button>
              )}
            </Tabs>
            {shown === null ? (
              <Button onClick={() => openSettings("Run commands")}>Edit run commands</Button>
            ) : shown.kind === "takeover"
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
                      ...(hasRuns && !pill ? [["Run commands", showRuns] as MenuItem] : []),
                    ]}
                  />
                )}
          </div>
          {failed}
          {shown === null ? (
            <RunPanes chat={chat} runs={runs} unread={unread} terminals={commands} />
          ) : (
            <TerminalView key={shown.id} id={shown.id} />
          )}
        </>
      )}
      {!running && (
        <>
          <Servers chat={chat} />
          <footer className="tab-foot">
            <span>
              Opens in the <Term word="worktree">worktree</Term>:{" "}
              {state !== null && <span title={where}>{shorten(where)}</span>}
            </span>
            <span className="tab-foot-end">⌃` toggles a terminal from any tab</span>
          </footer>
        </>
      )}
    </div>
  );
}

/** The terminal's title, with the repository it was opened in, numbered from the second of the
 *  same one on: `zsh`, `zsh 2`, `zsh · backend`. */
function named(terminals: readonly TerminalInfo[], at: number): string {
  const nameOf = ({ title, repo }: TerminalInfo) => (repo === null ? title : `${title} · ${repo}`);
  const title = nameOf(terminals[at]);
  const before = terminals.slice(0, at).filter((other) => nameOf(other) === title).length;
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

/** A card per server that runs on the chat's ports, to open in your browser or a Preview tab; a
 *  run command's port is in its own pane. */
function Servers({ chat }: { chat: OpenChat }) {
  const servers = useServerCards(chat.servers.filter((server) => !server.run));
  if (servers.length === 0) return null;
  return (
    <Rows className="terminal-servers" aria-label="Servers">
      {servers.map((server) => (
        <li key={server.port}>
          <Server chat={chat} server={server} />
        </li>
      ))}
    </Rows>
  );
}

function Server({ chat, server }: { chat: OpenChat; server: ServerView }) {
  const reveal = useReveal();
  const [error, setError] = useState<string | null>(null);

  function run(call: Promise<unknown>, then?: () => void) {
    setError(null);
    call.then(then, (failure) => setError(message(failure)));
  }

  return (
    <article className="terminal-server" aria-label={`Port ${server.port}`}>
      <header>
        <Dot tone="working" />
        <strong>Port {server.port} is open</strong>
        <IconButton icon="close" label="Close this card" onClick={() => closeServerCard(server)} />
      </header>
      <p title={server.name ?? undefined}>{serverName(chat, server)} for this chat's worktree.</p>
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
