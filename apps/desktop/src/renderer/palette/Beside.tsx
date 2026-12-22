// What the palette opened beside the main area, one at a time, until it is closed.

import type { ReactNode } from "react";

import { ChatPanel } from "../chat/ChatPanel";
import { IconButton } from "../design/Button";
import { MemoryPanel } from "../memory/MemoryPanel";
import { WorkflowsPanel } from "../workflows/WorkflowsPanel";
import { FileView } from "./FileView";
import type { Target } from "./search";

export const targetTitle = (target: Target): string =>
  target.kind === "file" ? target.path : target.kind === "workflow" ? target.name : target.title;

function body(target: Target): ReactNode {
  switch (target.kind) {
    case "chat":
      return <ChatPanel agent={target.id} />;
    case "file":
      return <FileView path={target.path} />;
    case "workflow":
      return <WorkflowsPanel show={target} />;
    case "memory":
      return <MemoryPanel show={target} />;
  }
}

export function Beside({ target, onClose }: { target: Target; onClose(): void }) {
  const title = targetTitle(target);
  return (
    <section className="beside" aria-label={`Beside: ${title}`}>
      <header>
        <h2 title={title}>{title}</h2>
        <IconButton icon="close" label={`Close ${title}`} onClick={onClose} />
      </header>
      <div className="view-body">{body(target)}</div>
    </section>
  );
}
