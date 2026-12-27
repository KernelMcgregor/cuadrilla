// The project's run commands in the chat's worktree (docs/design/33): a terminal per command side by
// side, each with its port, to open in the Preview tab, and Restart. None runs before you have
// confirmed them: until then they are listed, to confirm and run.

import { useState } from "react";

import type { TerminalInfo } from "../../main/terminals";
import type { OpenChat } from "../chats/open";
import { Dot } from "../design/Badge";
import { Button } from "../design/Button";
import { useReveal } from "../layout/reveal";
import { confirmRuns, type RunCommands } from "../runs/runs";
import { TerminalView } from "./TerminalView";

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

/** What failed, and a way to run what may fail; `busy` meanwhile. */
function useCall() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(call: () => Promise<unknown>) {
    setError(null);
    setBusy(true);
    try {
      await call();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }
  return { error, busy, run };
}

export function RunPanes({
  chat,
  runs,
  unread,
  terminals,
}: {
  chat: OpenChat;
  /** null: not read yet. */
  runs: RunCommands | null;
  /** Why they could not be read. */
  unread: string | null;
  terminals: TerminalInfo[];
}) {
  const { error, busy, run } = useCall();
  const said = error ?? unread;
  const failed = said !== null && (
    <p className="terminal-error" role="alert">
      {said}
    </p>
  );
  const start = () =>
    void run(async () => {
      if (runs?.confirmed === false) await confirmRuns(chat.project, runs.commands);
      await window.openfleet.terminal.run(chat.host);
    });

  if (terminals.length === 0) {
    if (runs === null) return <div className="terminal-none">{failed}</div>;
    return (
      <div className="terminal-none">
        {runs.commands.length === 0 ? (
          <p>No run command.</p>
        ) : (
          <>
            <dl className="run-list" aria-label="Run commands">
              {runs.commands.map((each) => (
                <div key={each.name}>
                  <dt>{each.name}</dt>
                  <dd>{each.command}</dd>
                </div>
              ))}
            </dl>
            <Button variant="primary" disabled={busy} onClick={start}>
              {runs.confirmed ? "Run" : "Confirm and run"}
            </Button>
          </>
        )}
        {failed}
      </div>
    );
  }
  // Those confirmed since the others were started.
  const waiting = (runs?.confirmed ? runs.commands : []).filter(
    (each) => !terminals.some((terminal) => terminal.title === each.name),
  );
  return (
    <>
      {failed}
      <div className="run-panes">
        {terminals.map((terminal) => (
          <Pane key={terminal.id} chat={chat} terminal={terminal} />
        ))}
        {waiting.map((each) => (
          <section key={each.name} className="run-pane" aria-label={each.name}>
            <header>
              <Dot />
              <strong>{each.name}</strong>
              <code>{each.command}</code>
              <Button variant="ghost" disabled={busy} onClick={start}>
                Run
              </Button>
            </header>
          </section>
        ))}
      </div>
    </>
  );
}

function Pane({ chat, terminal }: { chat: OpenChat; terminal: TerminalInfo }) {
  const reveal = useReveal();
  const { error, busy, run } = useCall();
  const { id, title, command, exited, exitCode } = terminal;
  const server = exited ? undefined : chat.servers.find((each) => each.run === title);
  return (
    <section className="run-pane" aria-label={title}>
      <header>
        <Dot
          tone={exited ? (exitCode === 0 ? undefined : "failed") : "working"}
          role="img"
          aria-label={exited ? "Ended" : "Running"}
        />
        <strong>{title}</strong>
        <code title={command ?? undefined}>{command}</code>
        {server !== undefined && (
          <Button
            className="run-port"
            title={`Open port ${server.port} in the Preview tab`}
            onClick={() =>
              void run(async () => {
                await window.openfleet.preview.open(chat.worktree, server.url);
                reveal("preview");
              })
            }
          >
            :{server.port}
          </Button>
        )}
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => void run(() => window.openfleet.terminal.restart(id))}
        >
          Restart
        </Button>
      </header>
      {error !== null && (
        <p className="terminal-error" role="alert">
          {error}
        </p>
      )}
      <TerminalView id={id} beside />
    </section>
  );
}
