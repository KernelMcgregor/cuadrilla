// The New task dialog: a task is a lead agent in a worktree of its own (spec item 2), started
// from free text. The source is free text until issues can be assigned (M5), and the workflow
// is the default until workflow files exist (M2). The task can be dictated.

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { Dictation } from "../dictation/Dictation";
import type { LiveState } from "./state";

export function NewTaskDialog({ state, onClose }: { state: LiveState; onClose(): void }) {
  const projects = state.projects;
  const [project, setProject] = useState(projects[0]?.name ?? "");
  const [task, setTask] = useState("");
  const baseOf = (name: string) => projects.find((p) => p.name === name)?.base_branch ?? "";
  const [base, setBase] = useState(baseOf(project));
  // The base branch follows the project until it is edited.
  const [baseEdited, setBaseEdited] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // While a dictation writes the task, it is read-only and can't be started.
  const [dictating, setDictating] = useState(false);
  const taskField = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => taskField.current?.focus(), []);

  function chooseProject(name: string) {
    setProject(name);
    if (!baseEdited) setBase(baseOf(name));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setError(null);
    try {
      await window.openfleet.agentd.call("POST", "/api/agents", {
        project,
        task: task.trim(),
        role: "lead",
        worktree: true,
        // Empty: the project's base branch.
        base: base.trim() || null,
      });
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSending(false);
    }
  }

  // While the task is being started, the dialog stays: closing it would lose agentd's answer.
  const close = () => {
    if (!sending) onClose();
  };

  // Escape closes; Tab and Shift+Tab go round the dialog's own fields, as in a modal.
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") return close();
    if (event.key !== "Tab") return;
    const fields = [
      ...(dialog.current?.querySelectorAll<HTMLElement>("input, select, textarea, button") ?? []),
    ].filter((field) => !(field as HTMLButtonElement).disabled);
    if (fields.length === 0) return;
    const first = fields[0];
    const last = fields[fields.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const ready = project !== "" && task.trim() !== "" && !sending && !dictating;
  return (
    <div className="overlay">
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-task-title"
        ref={dialog}
        onKeyDown={onKeyDown}
      >
        <h2 id="new-task-title">New task</h2>
        <form onSubmit={submit}>
          {projects.length === 0 && (
            <p className="placeholder">
              Add a project first: the task runs in a worktree of one of your repos.
            </p>
          )}
          <label>
            Project
            <select value={project} onChange={(event) => chooseProject(event.target.value)}>
              {projects.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Task
            <textarea
              ref={taskField}
              rows={5}
              value={task}
              readOnly={dictating}
              placeholder="What should the team do?"
              onChange={(event) => setTask(event.target.value)}
            />
          </label>
          <Dictation value={task} onChange={setTask} onActive={setDictating} />
          <label>
            Workflow
            <select defaultValue="default">
              <option value="default">Default</option>
            </select>
          </label>
          <label>
            Base branch
            <input
              value={base}
              onChange={(event) => {
                setBase(event.target.value);
                setBaseEdited(true);
              }}
            />
          </label>
          {error !== null && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="buttons">
            <button type="button" onClick={close} disabled={sending}>
              Cancel
            </button>
            <button type="submit" disabled={!ready}>
              Start task
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
