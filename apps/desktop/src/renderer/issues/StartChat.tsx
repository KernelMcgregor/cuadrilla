// The card under an issue that starts a chat on it: the workflow (Debug for a bug, when the folder
// has it), the model, and Start chat, which links the chat to the issue and opens it. An issue
// that has a chat opens that one too.

import { useEffect, useState } from "react";

import type { ListedIssue } from "../../main/trackers";
import { problem } from "../chats/api";
import { folderDefaults, folderProgram, modelName, offered, programLabel } from "../chats/models";
import { readWorkflows, startChat, type WorkflowChoice } from "../chats/start";
import { Button } from "../design/Button";
import { Menu, type MenuItem } from "../design/Menu";
import { useReveal } from "../layout/reveal";
import { selectAgent } from "../session/selection";
import { useLiveState } from "../tasks/useLiveState";
import { issueId, workflowFor } from "./issues";

/** The issues whose chat is starting: picking another issue meanwhile, and this one again, must
 *  not start two. */
const starting = new Set<string>();

/** `spec-build-approve` as people read it. */
const readable = (name: string) =>
  `${name.charAt(0).toUpperCase()}${name.slice(1)}`.replaceAll("-", " ");

const opens = (text: string) => (
  <>
    {text}{" "}
    <span className="opens" aria-hidden>
      ▾
    </span>
  </>
);

export function StartChat({ issue, chat }: { issue: ListedIssue; chat: string | undefined }) {
  const { state, running, starts } = useLiveState();
  const reveal = useReveal();
  const [workflows, setWorkflows] = useState<WorkflowChoice[] | null>(null);
  /** Yours; null until you pick: the issue's. "" is Auto. */
  const [picked, setPicked] = useState<string | null>(null);
  const [setup, setSetup] = useState<{ provider: string; model: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const project = state?.projects[0];
  const name = project?.name;
  const programs = offered(state);
  const own = folderProgram(state, project);
  const ownModel = name === undefined ? "" : folderDefaults(state, name, own).model;
  // A program that can no longer run takes its model with it.
  const runs = programs.some((each) => each.name === setup?.provider) ? setup : null;

  useEffect(() => {
    if (name === undefined) return;
    let current = true;
    readWorkflows(name)
      .then((rows) => {
        if (!current) return;
        setWorkflows(rows);
        setError(null);
      })
      // A bug must not start without its Debug: read again when the service is back.
      .catch((failure: unknown) => current && setError(problem(failure)));
    return () => {
      current = false;
    };
  }, [name, starts]);

  const asked = picked ?? workflowFor(issue) ?? "";
  const workflow = workflows?.some((each) => each.name === asked) ? asked : "";
  const model = runs?.model ?? ownModel;
  const shown = programs.find((each) => each.name === (runs?.provider ?? own));

  const workflowItems: MenuItem[] = [
    ["Auto", () => setPicked(""), workflow === ""],
    ...(workflows ?? []).map((each): MenuItem => [
      readable(each.name),
      () => setPicked(each.name),
      workflow === each.name,
    ]),
  ];
  const modelItems: MenuItem[] = [
    ["Default", () => setSetup(null), runs === null],
    ...programs.flatMap((program) =>
      program.models.map((each): MenuItem => [
        programs.length > 1
          ? `${programLabel(program, program.name)} · ${modelName(program, each.value)}`
          : modelName(program, each.value),
        () => setSetup({ provider: program.name, model: each.value }),
        runs?.provider === program.name && runs.model === each.value,
      ]),
    ),
  ];

  function open(id: string) {
    selectAgent(id);
    reveal("chat");
  }

  async function start() {
    const id = issueId(issue);
    if (name === undefined || starting.has(id)) return;
    starting.add(id);
    setBusy(true);
    setError(null);
    try {
      open(await startChat(name, "", { issue, ...(workflow !== "" && { workflow }), ...runs }));
    } catch (failure) {
      setError(problem(failure));
    } finally {
      starting.delete(id);
      setBusy(false);
    }
  }

  return (
    <section className="issue-start" aria-label="Start a chat for this issue">
      <h4>Start a chat for this issue</h4>
      <div className="choices">
        <Menu
          label="Workflow"
          text={opens(`Workflow: ${workflow === "" ? "Auto" : readable(workflow)}`)}
          items={workflowItems}
        />
        {programs.length > 0 && (
          <Menu
            label="Model"
            text={opens(model === "" ? "Default model" : modelName(shown, model))}
            items={modelItems}
          />
        )}
      </div>
      <Button
        variant="primary"
        // Not before the workflows are known: a bug would start without its Debug.
        disabled={busy || !running || workflows === null}
        onClick={() => void start()}
      >
        Start chat
      </Button>
      {chat !== undefined && <Button onClick={() => open(chat)}>Open chat</Button>}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
