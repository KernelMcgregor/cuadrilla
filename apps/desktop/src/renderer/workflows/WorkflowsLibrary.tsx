// The Workflows library: a card per workflow the lookup finds, with what it does, its steps,
// where it comes from and how many of the folder's chats used it; its menu opens, duplicates and
// copies it. Import YAML and New workflow are in the header. The panel around it
// (WorkflowsPanel) reads the list and opens what the library picks in its editor.

import { useRef, type ChangeEvent, type ReactNode } from "react";

import { Button } from "../design/Button";
import { Empty } from "../design/Empty";
import { Icon } from "../design/Icon";
import { Rows } from "../design/List";
import { Markdown } from "../design/Markdown";
import { Menu, type MenuItem } from "../design/Menu";
import {
  listed,
  SOURCE_LABEL,
  stepLabels,
  summary,
  usedIn,
  workflowTitle,
  type Source,
} from "./library";
import type { WorkflowList, WorkflowRow } from "./workflows";

export interface LibraryProps {
  /** null: not read yet. */
  list: WorkflowList | null;
  source: Source;
  /** The window has a folder, so the counts are its chats'. */
  project: boolean;
  /** What went wrong with a read or a copy. */
  error: string | null;
  onRetry(): void;
  /** What the last copy left to check. */
  notes: ReactNode;
  onOpen(row: WorkflowRow): void;
  onDuplicate(row: WorkflowRow): void;
  onNew(): void;
  onImport(file: File): void;
  /** A copy is being made. */
  copying: boolean;
  /** One of the repo's goes to your folder, one of yours to the repo. */
  onCopy(row: WorkflowRow): void;
}

/** What an empty source says. */
const NONE: Record<Source, string> = {
  all: "Workflows you can run chats with show here.",
  "built-in": "The workflows that come with the app show here.",
  repo: "Workflows saved with this repo's code show here.",
  user: "Workflows you save for all your folders show here.",
};

export function WorkflowsLibrary({
  list,
  source,
  project,
  error,
  onRetry,
  notes,
  onOpen,
  onDuplicate,
  onNew,
  onImport,
  copying,
  onCopy,
}: LibraryProps) {
  const file = useRef<HTMLInputElement>(null);
  const fallback = list?.default ?? "default";
  const shown = listed(list?.workflows ?? [], source, fallback);

  function picked(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0];
    event.target.value = ""; // the same file again is a new import
    if (chosen) onImport(chosen);
  }

  return (
    <section className="workflows-main" aria-label="Workflow library">
      <header className="workflows-head">
        <h2>Workflows</h2>
        <p>
          Recipes for how a chat runs: who works on it, in what order, and where it stops for you.
        </p>
        <Button onClick={() => file.current?.click()}>Import YAML</Button>
        <input
          ref={file}
          type="file"
          accept=".yaml,.yml"
          hidden
          aria-label="Workflow file to import"
          onChange={picked}
        />
        <Button variant="primary" onClick={onNew}>
          <Icon name="add" size="sm" />
          New workflow
        </Button>
      </header>
      {list === null && error !== null ? (
        <Empty
          icon="workflows"
          failed
          action={
            <Button variant="primary" onClick={onRetry}>
              Try again
            </Button>
          }
        >
          {error}
        </Empty>
      ) : list === null ? (
        <div className="workflows-body" aria-busy="true">
          <p className="ui-unseen">
            Reading the workflows…
          </p>
          <ul className="workflow-cards" aria-hidden="true">
            {[0, 1, 2].map((n) => (
              <li key={n} className="workflow-card" data-loading>
                <span />
                <span />
                <span />
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="workflows-body">
          {error !== null && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {notes}
          {shown.length === 0 ? (
            <Empty
              icon="workflows"
              action={
                <Button variant="primary" onClick={onNew}>
                  Make a workflow
                </Button>
              }
            >
              {NONE[source]}
            </Empty>
          ) : (
            <Rows className="workflow-cards" aria-label="Workflows">
              {shown.map((row) => (
                <Card
                  key={row.name}
                  row={row}
                  isDefault={project && row.name === fallback}
                  uses={project ? (list.uses[row.name] ?? 0) : null}
                  onOpen={() => onOpen(row)}
                  items={[
                    ["Open", () => onOpen(row)],
                    ["Duplicate", () => onDuplicate(row)],
                    // A built-in one is everywhere already.
                    ...(project && !copying && row.origin !== "built-in"
                      ? [
                          [
                            row.origin === "repo" ? "Copy to your folder" : "Copy to this repo",
                            () => onCopy(row),
                          ] satisfies MenuItem,
                        ]
                      : []),
                  ]}
                />
              ))}
            </Rows>
          )}
          {list.problems.length > 0 && (
            <ul className="problems" aria-label="Workflows that could not be read">
              {list.problems.map((problem) => (
                <li key={problem.file}>
                  <code>{problem.file}</code>: {problem.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function Card({
  row,
  isDefault,
  uses,
  items,
  onOpen,
}: {
  row: WorkflowRow;
  isDefault: boolean;
  /** null: no folder to count the chats of. */
  uses: number | null;
  items: MenuItem[];
  onOpen(): void;
}) {
  const steps = stepLabels(row.data);
  return (
    <li>
      <article className="workflow-card" aria-label={row.name}>
        <header>
          <h3>
            <button type="button" className="workflow-card-name" onClick={onOpen}>
              {workflowTitle(row.name)}
            </button>
          </h3>
          <span className="workflow-tag">{SOURCE_LABEL[row.origin] ?? row.origin}</span>
          {isDefault && (
            <span className="workflow-tag" data-strong>
              default for this repo
            </span>
          )}
          <Menu label={`More for ${row.name}`} items={items} />
        </header>
        <p className="workflow-card-description" title={row.description}>
          <Markdown text={summary(row.description)} inline />
        </p>
        {steps.length > 0 && (
          <ol className="workflow-steps" aria-label="Steps">
            {steps.map((step, n) => (
              <li key={n} data-kind={step.kind}>
                {n > 0 && <Icon name="forward" size="sm" />}
                <span>
                  {step.kind === "repeat" && <Icon name="repeat" size="sm" />}
                  {step.label}
                </span>
              </li>
            ))}
          </ol>
        )}
        {uses !== null && <p className="workflow-card-uses">{usedIn(uses)}</p>}
      </article>
    </li>
  );
}
