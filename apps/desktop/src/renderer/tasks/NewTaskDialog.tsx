// The New task dialog: a task is a lead agent in a worktree of its own (spec item 2), started
// from free text or from an issue (Assign to agent in the Issues panel), with the project's
// workflow or one the user picks. The task can be dictated. A task from an issue starts through
// the main process, which checks the issue against the repo's rules first (src/main/assign.ts).

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import type { IssueDetail } from "../../main/assign";
import { issueLabel } from "../../main/issueRules";
import { Dictation } from "../dictation/Dictation";
import { issueTask } from "../issues/task";
import { asWorkflowList } from "../workflows/workflows";
import type { LiveState } from "./state";

/** An issue to start the task from, in its project. */
export interface FromIssue {
  project: string;
  issue: IssueDetail;
}

export function NewTaskDialog({
  state,
  starts,
  onClose,
  from,
}: {
  state: LiveState;
  /** From `useLiveState`: the workflows are read again when the service comes up. */
  starts: number;
  /** With a notice when the task started but something after it went wrong. */
  onClose(notice?: string): void;
  from?: FromIssue;
}) {
  const projects = state.projects;
  const [project, setProject] = useState(from?.project ?? projects[0]?.name ?? "");
  const [task, setTask] = useState(from ? issueTask(from.issue) : "");
  // Empty: the project's own workflow (its `.agents/config.yaml`, else the built-in default).
  const [workflow, setWorkflow] = useState("");
  const [workflows, setWorkflows] = useState<string[]>([]);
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

  // The workflows the project can run; a choice the new project lacks goes back to its own.
  useEffect(() => {
    if (project === "") return;
    let cancelled = false;
    const query = new URLSearchParams({ project }).toString();
    window.openfleet.agentd
      .call("GET", `/api/workflows?${query}`)
      .then((raw) => {
        if (cancelled) return;
        const names = asWorkflowList(raw)?.workflows.map((w) => w.name) ?? [];
        setWorkflows(names);
        setWorkflow((chosen) => (names.includes(chosen) ? chosen : ""));
      })
      .catch(() => !cancelled && setWorkflows([]));
    return () => {
      cancelled = true;
    };
  }, [project, starts]);

  function chooseProject(name: string) {
    setProject(name);
    if (!baseEdited) setBase(baseOf(name));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setError(null);
    try {
      if (from) {
        const result = await window.openfleet.git.assignIssue(project, from.issue.key, {
          task: task.trim(),
          base: base.trim() || null,
          workflow: workflow || null,
        });
        if (!result.ok) throw new Error(result.error);
        onClose(result.warning ?? undefined);
        return;
      }
      await window.openfleet.agentd.call("POST", "/api/agents", {
        project,
        task: task.trim(),
        role: "lead",
        worktree: true,
        // Empty: the project's base branch.
        base: base.trim() || null,
        ...(workflow !== "" && { workflow }),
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

  const refusal = from?.issue.refusal ?? null;
  const ready = project !== "" && task.trim() !== "" && !sending && !dictating && refusal === null;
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
              Open a folder first: the task runs in a worktree of its repository.
            </p>
          )}
          {from && (
            <p className="from-issue">
              From issue {issueLabel(from.issue.key)}: {from.issue.title}
            </p>
          )}
          {refusal !== null && (
            <p className="error" role="alert">
              {refusal}
            </p>
          )}
          <label>
            Project
            <select
              value={project}
              // An issue's task runs in the issue's project.
              disabled={from !== undefined}
              onChange={(event) => chooseProject(event.target.value)}
            >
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
            <select value={workflow} onChange={(event) => setWorkflow(event.target.value)}>
              <option value="">Project default</option>
              {workflows.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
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
