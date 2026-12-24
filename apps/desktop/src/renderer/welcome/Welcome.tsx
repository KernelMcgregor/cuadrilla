// A window without a folder: Open folder, Clone repository, New project and the recent folders.
// When one can't be opened, one line says why. Once one opens here, App shows it in this window.

import { useCallback, useEffect, useState } from "react";

import type { OpenResult, ShownFolder } from "../../main/folders";
import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import { WelcomeStatus } from "../layout/StatusBar";
import { TopBar } from "../layout/TopBar";
import { mac, shortcut } from "../palette/keys";
import { Palette } from "../palette/Palette";
import type { Item } from "../palette/search";
import { usePalette } from "../palette/usePalette";
import { useLiveState } from "../tasks/useLiveState";
import { StartDialog, type Start } from "./StartDialog";
import { lastOpened } from "./when";

export function Welcome() {
  const api = window.openfleet.folder;
  const { state } = useLiveState();
  const [recent, setRecent] = useState<ShownFolder[]>([]);
  const [opening, setOpening] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [starting, setStarting] = useState<Start | null>(null);
  const [palette, setPalette] = usePalette();

  const readRecent = useCallback(() => {
    api.recent().then(setRecent, () => {}); // without them, Open folder still works
  }, [api]);
  // Again with each live state: it has the projects' names and their chats at work.
  useEffect(readRecent, [readRecent, state]);

  async function open(run: () => Promise<OpenResult>) {
    setOpening(true);
    setRefusal(null);
    try {
      const result = await run();
      if (result.state === "refused") setRefusal(result.error);
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error));
    } finally {
      setOpening(false);
      readRecent();
    }
  }

  function start(kind: Start) {
    setRefusal(null);
    setStarting(kind);
  }

  const command = (title: string, run: () => void, detail?: string): Item => ({
    key: `command:${title}:${detail ?? ""}`,
    group: "Commands",
    icon: "folder",
    title,
    detail,
    action: { kind: "command", run },
  });
  const commands = (): Item[] =>
    opening
      ? []
      : [
          command("Open folder…", () => void open(api.pick)),
          command("Clone repository…", () => start("clone")),
          command("New project", () => start("create")),
          ...recent.map(({ name, path, shown }) =>
            command(`Open ${name}`, () => void open(() => api.openRecent(path)), shown),
          ),
        ];

  return (
    <div className="app">
      <TopBar folder={null} state={state} onSearch={() => setPalette(true)} />
      <main className="welcome" aria-busy={opening}>
        <div className="welcome-body">
          <h1>cuadrilla</h1>
          <p>Open a folder. Each message you send starts a chat that a team of agents works on.</p>
          <div className="welcome-actions">
            <Button variant="primary" onClick={() => void open(api.pick)} disabled={opening}>
              <Icon name="folder" size="sm" />
              Open folder…
            </Button>
            <Button onClick={() => start("clone")} disabled={opening}>
              Clone repository…
            </Button>
            <Button onClick={() => start("create")} disabled={opening}>
              New project
            </Button>
          </div>
          {opening && (
            <p role="status">Opening… This waits for the service when it is still starting.</p>
          )}
          {refusal && (
            <p className="refusal" role="alert">
              {refusal}
            </p>
          )}
          {recent.length > 0 && (
            <section aria-labelledby="recent-folders">
              <h2 id="recent-folders">Recent</h2>
              <ul className="recent-folders">
                {recent.map(({ path, name, shown, working, openedAt }) => (
                  <li key={path}>
                    <button
                      type="button"
                      disabled={opening}
                      onClick={() => void open(() => api.openRecent(path))}
                    >
                      <Icon name="folder" size="sm" />
                      <span className="recent-name">{name}</span>
                      <code title={path}>{shown}</code>
                      <span className="recent-when">
                        {working > 0
                          ? `${working} ${working === 1 ? "chat" : "chats"} working`
                          : lastOpened(openedAt)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <footer className="welcome-status" aria-label="Status">
            <WelcomeStatus />
            <span className="welcome-keys">
              {shortcut("O")} open · {mac() ? "⇧⌘N" : "Ctrl+Shift+N"} new window
            </span>
          </footer>
        </div>
      </main>
      {starting && <StartDialog kind={starting} onClose={() => setStarting(null)} />}
      {palette && (
        <Palette
          project={null}
          folder={false}
          commands={commands()}
          onClose={() => setPalette(false)}
          onOpen={({ action }) => {
            setPalette(false);
            if (action.kind === "command") action.run();
          }}
        />
      )}
    </div>
  );
}
