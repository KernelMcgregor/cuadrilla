// What you do with a drawn diagram: open its page in the browser, or save it as a picture or a PDF.

import { useState } from "react";

import type { DiagramFormat, DiagramRef } from "../../main/diagrams";
import { problem } from "../chats/api";
import { useDark } from "../design/appearance";
import { Button } from "../design/Button";
import { Menu } from "../design/Menu";

export function useDiagramActions(of: DiagramRef | null, title: string) {
  const dark = useDark();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: (ref: DiagramRef) => Promise<unknown>) {
    if (of === null) return;
    setBusy(true);
    setError(null);
    try {
      await action(of);
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }
  const save = (format: DiagramFormat) => () =>
    void run((ref) => window.openfleet.diagram.export(ref, format, title, dark));

  return {
    error,
    open: (
      <Button disabled={busy || of === null} onClick={() => void run(window.openfleet.diagram.open)}>
        Open in browser
      </Button>
    ),
    save: (
      <Menu
        label="Export"
        disabled={busy || of === null}
        text={
          <>
            {busy ? "Exporting…" : "Export"} <span className="opens" aria-hidden>▾</span>
          </>
        }
        items={[
          ["PNG picture", save("png")],
          ["PDF", save("pdf")],
        ]}
      />
    ),
  };
}
