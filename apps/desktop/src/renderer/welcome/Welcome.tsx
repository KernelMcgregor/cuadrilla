// A window without a folder: Open Folder, Clone repository, New project and the recent folders.
// When one can't be opened, one line says why. Once one opens here, App shows it in this window.

import { useCallback, useEffect, useState, type ReactNode } from "react";

import type { Folder, OpenResult } from "../../main/folders";
import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import { List, ListRow } from "../design/List";
import { StartDialog, type Start } from "./StartDialog";

export function Welcome({ statusBar }: { statusBar: ReactNode }) {
  const api = window.openfleet.folder;
  const [recent, setRecent] = useState<Folder[]>([]);
  const [opening, setOpening] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [starting, setStarting] = useState<Start | null>(null);

  const readRecent = useCallback(() => {
    api.recent().then(setRecent, () => {}); // without them, Open Folder still works
  }, [api]);
  useEffect(readRecent, [readRecent]);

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

  return (
    <div className="app">
      <header className="topbar">
        <strong>cuadrilla</strong>
      </header>
      <main className="welcome" aria-busy={opening}>
        <h1>cuadrilla</h1>
        <p>
          Open a folder, with or without Git. Each task you start in it is worked on by a team of
          agents, apart from your own files.
        </p>
        <div className="welcome-actions">
          <Button variant="primary" onClick={() => void open(api.pick)} disabled={opening}>
            <Icon name="folder" size="sm" />
            Open Folder…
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
          <div className="refusal" role="alert">
            <p>{refusal}</p>
          </div>
        )}
        {recent.length > 0 && (
          <section aria-labelledby="recent-folders">
            <h2 id="recent-folders">Recent folders</h2>
            <List>
              {recent.map(({ path, name }) => (
                <ListRow
                  key={path}
                  title={name}
                  leading={<Icon name="folder" size="sm" />}
                  detail={path}
                  disabled={opening}
                  onClick={() => void open(() => api.openRecent(path))}
                />
              ))}
            </List>
          </section>
        )}
      </main>
      {statusBar}
      {starting && <StartDialog kind={starting} onClose={() => setStarting(null)} />}
    </div>
  );
}
