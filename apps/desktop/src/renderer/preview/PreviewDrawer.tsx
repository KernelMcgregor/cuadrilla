// The drawer under the preview: the active tab's console and network log, kept by the main
// process (src/main/previewLog.ts). What a page logs and fetches is its own text, data from the
// app under development: it is shown as text, never as markup (spec principle 11).

import { useEffect, useState } from "react";

import type { PreviewLog } from "../../main/previewLog";
import { Button } from "../design/Button";
import { Tab, Tabs } from "../design/Tabs";

type View = "console" | "network";

const EMPTY: PreviewLog = { console: [], network: [] };

/** The drawer for the tab `tab`, the active one. */
export function PreviewDrawer({ tab }: { tab: string }) {
  const preview = window.openfleet.preview;
  const [log, setLog] = useState<PreviewLog>(EMPTY);
  const [open, setOpen] = useState<View | null>(null);

  // The tab's log at once, then again each time the main process says it changed.
  useEffect(() => {
    let current = true;
    const fetch = () =>
      preview.log(tab).then(
        (next) => {
          if (current) setLog(next);
        },
        // The tab closed in the meantime: the drawer goes with it.
        () => {},
      );
    setLog(EMPTY);
    fetch();
    const stop = preview.onLogged((ids) => {
      if (ids.includes(tab)) fetch();
    });
    return () => {
      current = false;
      stop();
    };
  }, [preview, tab]);

  const toggle = (view: View) => setOpen(open === view ? null : view);
  const views: [View, string, number][] = [
    ["console", "Console", log.console.length],
    ["network", "Network", log.network.length],
  ];

  return (
    <section className="preview-drawer" data-open={open !== null} aria-label="Console and network">
      <div className="preview-drawer-bar">
        <Tabs label="Drawer">
          {views.map(([view, name, count]) => (
            <Tab
              key={view}
              id={`preview-drawer-${view}`}
              selected={open === view}
              // With no view open none is selected, and each is reached by Tab.
              tabIndex={open === null || open === view ? 0 : -1}
              onClick={() => toggle(view)}
            >
              {`${name} (${count})`}
            </Tab>
          ))}
        </Tabs>
        {open !== null && (
          <Button
            variant="ghost"
            aria-label="Clear the log"
            onClick={() => preview.clearLog(tab).catch(() => {})}
          >
            Clear
          </Button>
        )}
      </div>
      {open !== null && (
        <div
          className="preview-drawer-body"
          role="tabpanel"
          aria-label={open === "console" ? "Console" : "Network"}
        >
          {open === "console" ? <Console log={log} /> : <Network log={log} />}
        </div>
      )}
    </section>
  );
}

function Console({ log }: { log: PreviewLog }) {
  if (log.console.length === 0) return <p className="placeholder">Nothing logged yet.</p>;
  return (
    <ol className="preview-console">
      {log.console.map((entry, index) => (
        <li key={index} data-level={entry.level}>
          <span className="preview-level">{entry.level}</span>
          <span className="preview-message">{entry.message}</span>
          {entry.source !== "" && (
            <span className="preview-source">{`${entry.source}:${entry.line}`}</span>
          )}
        </li>
      ))}
    </ol>
  );
}

function Network({ log }: { log: PreviewLog }) {
  if (log.network.length === 0) return <p className="placeholder">No requests yet.</p>;
  return (
    <table className="preview-network">
      <thead>
        <tr>
          <th>Method</th>
          <th>URL</th>
          <th>Status</th>
          <th>Type</th>
          <th>Time</th>
        </tr>
      </thead>
      <tbody>
        {log.network.map((request, index) => (
          <tr key={index} data-failed={request.error !== null}>
            <td>{request.method}</td>
            <td title={request.url}>{request.url}</td>
            <td>{request.error ?? (request.status === null ? "…" : String(request.status))}</td>
            <td>{request.type}</td>
            <td>{request.time === null ? "" : `${request.time} ms`}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
