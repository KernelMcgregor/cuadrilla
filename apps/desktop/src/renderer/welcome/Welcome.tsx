// A window without a folder: Open Folder and the recent folders. When one can't be opened, one
// line says why, with `git init` offered where that would help. Once one opens here, App shows
// it in this window.

import { useCallback, useEffect, useState, type ReactNode } from "react";

import type { Folder, OpenResult } from "../../main/folders";
import { Button } from "../design/Button";
import { List, ListRow } from "../design/List";

export function Welcome({ statusBar }: { statusBar: ReactNode }) {
  const api = window.openfleet.folder;
  const [recent, setRecent] = useState<Folder[]>([]);
  const [opening, setOpening] = useState(false);
  const [refusal, setRefusal] = useState<{ error: string; canInit: boolean } | null>(null);

  const readRecent = useCallback(() => {
    api.recent().then(setRecent, () => {}); // without them, Open Folder still works
  }, [api]);
  useEffect(readRecent, [readRecent]);

  async function open(run: () => Promise<OpenResult>) {
    setOpening(true);
    setRefusal(null);
    try {
      const result = await run();
      if (result.state === "refused") setRefusal(result);
    } catch (error) {
      setRefusal({ error: error instanceof Error ? error.message : String(error), canInit: false });
    } finally {
      setOpening(false);
      readRecent();
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <strong>cuadrilla</strong>
      </header>
      <main className="welcome" aria-busy={opening}>
        <h1>Open a folder to start</h1>
        <p>A folder in a git repository. Your agents work in worktrees of it.</p>
        <Button variant="primary" onClick={() => void open(api.pick)} disabled={opening}>
          Open Folder…
        </Button>
        {opening && (
          <p role="status">Opening… This waits for the service when it is still starting.</p>
        )}
        {refusal && (
          <div className="refusal" role="alert">
            <p>{refusal.error}</p>
            {refusal.canInit && (
              <button type="button" onClick={() => void open(api.init)}>
                Run git init
              </button>
            )}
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
    </div>
  );
}
