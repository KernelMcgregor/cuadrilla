// The Workflows library: a card per workflow the lookup finds, with its steps, where it comes
// from, how many of the project's chats used it and how many run it now; filters by where they
// come from, the chats running a workflow now, and Import YAML, New workflow, Duplicate and Copy to. The
// panel around it (WorkflowsPanel) reads the list and opens what the library picks in its
// editor.

import { useRef, useState, type ChangeEvent } from "react";

import { Badge, Dot } from "../design/Badge";
import { Button } from "../design/Button";
import { List, ListRow } from "../design/List";
import {
  countSources,
  SOURCES,
  SOURCE_LABEL,
  stepLabels,
  titled,
  usedIn,
  type Source,
} from "./library";
import type { WorkflowList, WorkflowRow } from "./workflows";

export interface LibraryProps {
  list: WorkflowList;
  /** A project is picked, so the counts are its chats'. */
  project: boolean;
  onOpen(row: WorkflowRow): void;
  onDuplicate(row: WorkflowRow): void;
  onNew(): void;
  onImport(file: File): void;
  /** The other projects, to copy a workflow to. */
  projects: string[];
  /** A copy is being made. */
  copying: boolean;
  /** `to` null: the user's folder. */
  onCopy(row: WorkflowRow, to: string | null): void;
}

export function WorkflowsLibrary({
  list,
  project,
  onOpen,
  onDuplicate,
  onNew,
  onImport,
  projects,
  copying,
  onCopy,
}: LibraryProps) {
  const [source, setSource] = useState<Source>("all");
  const file = useRef<HTMLInputElement>(null);
  const counts = countSources(list.workflows);
  const shown = list.workflows.filter((row) => source === "all" || row.origin === source);
  const fallback = list.default ?? "default";

  function picked(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0];
    event.target.value = ""; // the same file again is a new import
    if (chosen) onImport(chosen);
  }

  return (
    <div className="workflows-library">
      <aside className="workflows-side" aria-label="Workflow sources">
        <List label="Sources">
          {SOURCES.map(([id, title]) => (
            <ListRow
              key={id}
              title={title}
              meta={counts[id]}
              selected={source === id}
              onClick={() => setSource(id)}
            />
          ))}
        </List>
        {project && (
          <>
            <h3 className="workflows-heading">Running now</h3>
            {list.running.length === 0 ? (
              <p className="workflows-note">No chat runs a workflow now.</p>
            ) : (
              <ul className="workflows-running" aria-label="Running now">
                {list.running.map((run) => (
                  <li key={run.chat}>
                    <Dot tone={run.waiting ? "waiting" : "working"} aria-hidden="true" />
                    <span className="workflows-running-text">
                      <span className="workflows-running-title">{run.title}</span>
                      <span className="workflows-running-step">
                        {run.workflow}
                        {run.step !== null && ` · ${titled(run.step)}`}
                        {run.place !== null && ` (${run.place})`}
                        {run.waiting && " · waiting on you"}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        <p className="workflows-note">
          Workflows are YAML files in <code>.agents/workflows/</code>, so they live with the code.
        </p>
      </aside>
      <section className="workflows-main" aria-label="Workflow library">
        <header>
          <div>
            <h2>Workflows</h2>
            <p className="workflows-note">
              Recipes for how a chat runs: who works on it, in what order, and where it stops for
              you.
            </p>
          </div>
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
            New workflow
          </Button>
        </header>
        {shown.length === 0 ? (
          <p className="placeholder">No workflows here yet.</p>
        ) : (
          <ul className="workflow-cards" aria-label="Workflows">
            {shown.map((row) => (
              <Card
                key={row.name}
                row={row}
                isDefault={project && row.name === fallback}
                uses={project ? (list.uses[row.name] ?? 0) : null}
                running={list.running.filter((run) => run.workflow === row.name).length}
                onOpen={() => onOpen(row)}
                onDuplicate={() => onDuplicate(row)}
                projects={projects}
                copying={copying}
                onCopy={(to) => onCopy(row, to)}
              />
            ))}
          </ul>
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
      </section>
    </div>
  );
}

function Card({
  row,
  isDefault,
  uses,
  running,
  onOpen,
  onDuplicate,
  projects,
  copying,
  onCopy,
}: {
  row: WorkflowRow;
  isDefault: boolean;
  /** null: no project to count the chats of. */
  uses: number | null;
  running: number;
  onOpen(): void;
  onDuplicate(): void;
  projects: string[];
  copying: boolean;
  onCopy(to: string | null): void;
}) {
  /** Where to copy it: `user`, `project:<name>`, or "" until one is picked. */
  const [to, setTo] = useState("");
  const steps = stepLabels(row.data);
  // A built-in one is everywhere already.
  const copies = row.origin !== "built-in" && (row.origin === "repo" || projects.length > 0);
  return (
    <li className="workflow-card">
      <article aria-label={row.name}>
        <header>
          <h3>
            <button type="button" className="workflow-card-name" onClick={onOpen}>
              {row.name}
            </button>
          </h3>
          <Badge>{SOURCE_LABEL[row.origin] ?? row.origin}</Badge>
          {isDefault && <span className="workflow-card-default">default for this repo</span>}
        </header>
        {row.description && <p className="workflow-card-description">{row.description}</p>}
        {steps.length > 0 && (
          <ol className="workflow-steps" aria-label="Steps">
            {steps.map((step, n) => (
              <li key={n} data-kind={step.kind}>
                {step.label}
                {step.loops && (
                  <span className="workflow-step-loop" title="repeats until its check passes">
                    {" "}
                    ↺
                  </span>
                )}
              </li>
            ))}
          </ol>
        )}
        <footer>
          {uses !== null && <span className="workflow-card-uses">{usedIn(uses)}</span>}
          {running > 0 && <Badge tone="working">{running} running now</Badge>}
          {copies && (
            <span className="workflow-card-copy">
              <select
                aria-label={`Copy ${row.name} to`}
                value={to}
                onChange={(event) => setTo(event.target.value)}
              >
                <option value="">Copy to…</option>
                {row.origin === "repo" && <option value="user">Your folder</option>}
                {projects.map((name) => (
                  <option key={name} value={`project:${name}`}>
                    {name}
                  </option>
                ))}
              </select>
              {to !== "" && (
                <Button
                  variant="ghost"
                  aria-label={`Copy ${row.name}`}
                  title="Copies the workflow and the roles it names"
                  disabled={copying}
                  onClick={() => {
                    onCopy(to === "user" ? null : to.slice("project:".length));
                    setTo("");
                  }}
                >
                  Copy
                </Button>
              )}
            </span>
          )}
          <Button variant="ghost" aria-label={`Duplicate ${row.name}`} onClick={onDuplicate}>
            Duplicate
          </Button>
        </footer>
      </article>
    </li>
  );
}
