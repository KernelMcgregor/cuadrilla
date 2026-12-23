// New chat (ADR 0013, ADR 0015): the Chats view's main area as a chat app's first screen. A large
// composer: attach a file of the folder, dictate, pick the program, model and effort (ADR 0014:
// the folder's by default, and only programs installed and signed in), a workflow (Auto: the
// folder's default, else the one the lead picks) and, in a Git folder, the branch to start from.
// Send starts a chat with the message (`POST /api/projects/<name>/chats`) and opens it. Below, the folder's open issues that
// have no chat yet: picking one starts the chat from it, and links the two. An issue picked here
// or in the Issues view may ask for a workflow (Debug for a bug), which is picked if the folder
// has it.

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import type { ListedIssue } from "../../main/trackers";
import { issueLabel } from "../../main/issueRules";
import { Button, IconButton } from "../design/Button";
import { Icon } from "../design/Icon";
import { Menu, type MenuItem } from "../design/Menu";
import { Dictation } from "../dictation/Dictation";
import { workflowFor } from "../issues/issues";
import { withIssue } from "../issues/task";
import { useDraft } from "../layout/drafts";
import { useReveal } from "../layout/reveal";
import { label, withAttachments, type Attachment } from "../session/attachments";
import { FilePicker } from "../session/Composer";
import { selectAgent } from "../session/selection";
import { useLiveState } from "../tasks/useLiveState";
import { asWorkflowList } from "../workflows/workflows";
import { chatsPath, chatsChanged, problem } from "./api";
import { folderDefaults, folderProgram, modelLabel, offered, programLabel } from "./models";
import { type NewChatShown, openNewChat, useNewChat } from "./newChatStore";

/** How many issue cards are offered. */
export const CARDS = 3;
/** The agents' own branches, which no chat starts from. */
const AGENT_BRANCH = /^orch\//;

interface Choice {
  name: string;
  description: string;
}

export function NewChat({
  folder,
  onManageWorkflows,
}: {
  /** The window's folder's name, for the heading. */
  folder: string;
  onManageWorkflows(): void;
}) {
  const { state, running, starts } = useLiveState();
  const shown = useNewChat();
  const issue = shown?.issue ?? null;
  const reveal = useReveal();
  const [text, setText] = useDraft("new-chat", "");
  const [attachments, setAttachments] = useDraft<Attachment[]>("new-chat:attached", []);
  // "": Auto, the folder's own workflow, else the lead's pick. The branch: null, the project's
  // base branch.
  const [workflow, setWorkflow] = useDraft("new-chat:workflow", "");
  const [branch, setBranch] = useDraft<string | null>("new-chat:branch", null);
  // The program, model and effort: "", the folder's.
  const [program, setProgram] = useDraft("new-chat:program", "");
  const [model, setModel] = useDraft("new-chat:model", "");
  const [effort, setEffort] = useDraft("new-chat:effort", "");
  const [workflows, setWorkflows] = useState<Choice[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [issues, setIssues] = useState<ListedIssue[]>([]);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // While a dictation writes into the box, it is read-only and can't be sent.
  const [dictating, setDictating] = useState(false);

  // The window's folder is one project (main/folders.ts).
  const project = state?.projects[0];
  const name = project?.name;
  const git = project !== undefined && project.git !== false;
  const base = project?.base_branch ?? "";

  // Only programs that can run here are offered; a choice that no longer can is dropped, with
  // its model and effort, which belong to it.
  const programs = offered(state);
  const picked = programs.some((each) => each.name === program) ? program : "";
  const runsOn = picked || folderProgram(state, project);
  const provider = programs.find((each) => each.name === runsOn);
  const defaults = name === undefined ? null : folderDefaults(state, name, runsOn);
  const pickedModel = picked === program ? model : "";
  const pickedEffort =
    picked === program && provider?.efforts.includes(effort) === true ? effort : "";

  // The workflows the folder can run; a choice it lost goes back to Auto.
  useEffect(() => {
    if (name === undefined) return;
    let current = true;
    const query = new URLSearchParams({ project: name }).toString();
    window.openfleet.agentd
      .call("GET", `/api/workflows?${query}`)
      .then((raw) => {
        if (!current) return;
        const rows = asWorkflowList(raw)?.workflows ?? [];
        setWorkflows(rows.map(({ name, description }) => ({ name, description })));
        setWorkflow((chosen) => (rows.some((row) => row.name === chosen) ? chosen : ""));
      })
      .catch(() => current && setWorkflows([]));
    return () => {
      current = false;
    };
  }, [name, starts]);

  // The workflow the issue asks for, once, when the folder has it; your own pick stays after.
  const applied = useRef<NewChatShown | null>(null);
  useEffect(() => {
    const asked = shown?.workflow ?? null;
    if (shown === null || asked === null || applied.current === shown) return;
    if (!workflows.some((each) => each.name === asked)) return;
    applied.current = shown;
    setWorkflow(asked);
  }, [shown, workflows]);

  // The branch it was opened on (a pull request's), once; your own pick stays after.
  const branchApplied = useRef<NewChatShown | null>(null);
  useEffect(() => {
    const asked = shown?.branch ?? null;
    if (shown === null || asked === null || branchApplied.current === shown) return;
    branchApplied.current = shown;
    setBranch(asked);
  }, [shown]);

  // The folder's own branches, the base first, read again when New chat opens: a pull request's
  // branch may have just been fetched.
  useEffect(() => {
    if (name === undefined || !git) return;
    let current = true;
    window.openfleet.git
      .graph(name)
      .then((graph) => {
        if (!current) return;
        const own = graph.branches
          .map((each) => each.name)
          .filter((each) => !AGENT_BRANCH.test(each));
        setBranches(own);
        setBranch((chosen) => (chosen !== null && own.includes(chosen) ? chosen : null));
      })
      .catch(() => current && setBranches([]));
    return () => {
      current = false;
    };
  }, [name, git, starts, shown]);

  // The open issues no chat works on yet, the last changed first.
  useEffect(() => {
    let current = true;
    const read = () =>
      Promise.resolve()
        .then(() => window.openfleet.issues.state())
        .then((tracked) => {
          if (!current) return;
          const linked = new Set(tracked.links.map((link) => `${link.source}:${link.key}`));
          const open = tracked.issues
            .filter((each) => each.state === "open" && !linked.has(`${each.source}:${each.key}`))
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
          setIssues(open.slice(0, CARDS));
        })
        .catch(() => current && setIssues([]));
    void read();
    let stop = () => {};
    try {
      stop = window.openfleet.issues.onChange(() => void read());
    } catch {
      // No trackers in this window.
    }
    return () => {
      current = false;
      stop();
    };
  }, []);

  const empty = text.trim() === "" && attachments.length === 0 && issue === null;
  const ready = !empty && !busy && !dictating && running && name !== undefined;

  async function send() {
    if (!ready || name === undefined) return;
    setBusy(true);
    setError(null);
    try {
      const written = withAttachments(text, attachments);
      const reply = (await window.openfleet.agentd.call("POST", chatsPath(name), {
        message: issue === null ? written : withIssue(written, issue),
        ...(workflow !== "" && { workflow }),
        ...(branch !== null && branch !== base && { branch }),
        // A model or an effort is the shown program's, so that program goes with it.
        ...((picked !== "" || pickedModel !== "" || pickedEffort !== "") && { provider: runsOn }),
        ...(pickedModel !== "" && { model: pickedModel }),
        ...(pickedEffort !== "" && { effort: pickedEffort }),
      })) as { chat?: { id?: unknown } } | null;
      const id = reply?.chat?.id;
      if (typeof id !== "string") throw new Error("The service started no chat.");
      setText("");
      setAttachments([]);
      if (issue !== null) {
        // The chat runs whether or not the link is kept: the link only tells the Issues view.
        await window.openfleet.issues.link(issue.source, issue.key, id).catch(() => {});
      }
      chatsChanged();
      selectAgent(id);
      reveal("chat");
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }

  const chosen = workflows.find((each) => each.name === workflow);
  const workflowItems: MenuItem[] = [
    [
      "Auto",
      () => setWorkflow(""),
      workflow === "",
      { detail: "The folder's default, else the lead picks one" },
    ],
    ...workflows.map(
      (each): MenuItem => [
        each.name,
        () => setWorkflow(each.name),
        workflow === each.name,
        { detail: each.description },
      ],
    ),
    ["Manage workflows…", onManageWorkflows],
  ];
  const folderOwn = folderProgram(state, project);
  const programItems: MenuItem[] = programs.map((each) => [
    programLabel(each, each.name),
    () => {
      if (each.name === runsOn) return;
      // Model names are a program's own; an effort carries over where the program has it.
      setProgram(each.name === folderOwn ? "" : each.name);
      setModel("");
      setEffort((now) => (each.efforts.includes(now) ? now : ""));
    },
    each.name === runsOn,
    each.name === folderOwn ? { detail: "The folder's program" } : undefined,
  ]);
  const ownWord = (value: string, shown: string) =>
    value === "" ? "The program's own" : `The folder's: ${shown}`;
  const modelItems: MenuItem[] = [
    [
      "Default",
      () => setModel(""),
      pickedModel === "",
      { detail: ownWord(defaults?.model ?? "", modelLabel(provider, defaults?.model ?? "")) },
    ],
    ...(provider?.models ?? []).map(
      (each): MenuItem => [
        each.label,
        () => setModel(each.value),
        pickedModel === each.value,
        each.label === each.value ? undefined : { detail: each.value },
      ],
    ),
  ];
  const effortItems: MenuItem[] = [
    [
      "Default",
      () => setEffort(""),
      pickedEffort === "",
      { detail: ownWord(defaults?.effort ?? "", defaults?.effort ?? "") },
    ],
    ...(provider?.efforts ?? []).map(
      (each): MenuItem => [each, () => setEffort(each), pickedEffort === each],
    ),
  ];
  const from = branch ?? base;
  const branchItems: MenuItem[] = (branches.length > 0 ? branches : [base]).map((each) => [
    each,
    () => setBranch(each === base ? null : each),
    each === from,
  ]);

  return (
    <div className="new-chat-screen">
      <h2>What should we work on in {folder}?</h2>
      <form
        className="new-chat-composer"
        aria-label="New chat"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea
          aria-label="Message"
          placeholder={
            issue === null
              ? "Describe the task, or ask a question"
              : "Add anything the issue leaves out"
          }
          rows={3}
          value={text}
          readOnly={dictating}
          autoFocus
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {(attachments.length > 0 || issue !== null) && (
          <ul className="attachments" aria-label="Attachments">
            {issue !== null && (
              <li className="chip" data-kind="issue">
                {issueLabel(issue.key)} {issue.title}
                <IconButton
                  icon="close"
                  label={`Remove ${issueLabel(issue.key)}`}
                  onClick={() => openNewChat(null)}
                />
              </li>
            )}
            {attachments.map((attachment, index) => (
              <li key={index} className="chip" data-kind={attachment.kind}>
                {label(attachment)}
                <IconButton
                  icon="close"
                  label={`Remove ${label(attachment)}`}
                  onClick={() => setAttachments((now) => now.filter((_, at) => at !== index))}
                />
              </li>
            ))}
          </ul>
        )}
        {picking && (
          <FilePicker
            where={folder}
            load={async () => ({ files: (await window.openfleet.folder.files()).paths })}
            onPick={(path) => {
              setAttachments((now) => [...now, { kind: "file", path }]);
              setPicking(false);
            }}
            onCancel={() => setPicking(false)}
          />
        )}
        <div className="new-chat-bar">
          <Menu label="Attach" icon="add" items={[["File…", () => setPicking(true)]]} />
          {programs.length > 0 && (
            <>
              <Menu
                label="Program"
                text={programLabel(provider, runsOn)}
                items={programItems}
              />
              <Menu
                label="Model"
                text={pickedModel === "" ? "Default model" : modelLabel(provider, pickedModel)}
                items={modelItems}
              />
              {(provider?.efforts.length ?? 0) > 0 && (
                <Menu
                  label="Effort"
                  text={pickedEffort === "" ? "Default effort" : `Effort: ${pickedEffort}`}
                  items={effortItems}
                />
              )}
            </>
          )}
          <Menu
            label="Workflow"
            text={`Workflow: ${chosen?.name ?? "Auto"}`}
            items={workflowItems}
          />
          {git && base !== "" && (
            <Menu label="Branch" text={`Branch from ${from}`} items={branchItems} />
          )}
          <span className="new-chat-end">
            <Dictation value={text} onChange={setText} onActive={setDictating} />
            <Button variant="primary" type="submit" aria-label="Send" disabled={!ready}>
              <Icon name="send" size="sm" />
            </Button>
          </span>
        </div>
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
      {issues.length > 0 && (
        <section className="new-chat-issues" aria-label="Start from an issue">
          {issues.map((each) => (
            <button
              key={`${each.source}:${each.key}`}
              type="button"
              className="issue-card"
              aria-pressed={issue?.source === each.source && issue.key === each.key}
              onClick={() => openNewChat(each, workflowFor(each))}
            >
              <span className="issue-card-key">
                {[issueLabel(each.key), each.labels[0]].filter(Boolean).join(" · ")}
              </span>
              <span className="issue-card-title">{each.title}</span>
            </button>
          ))}
        </section>
      )}
      <p className="new-chat-note">
        Each chat gets its own lead agent{git ? ", and its own branch once it changes code" : ""}.
        The workflow decides which agents work on it and where it stops for you.
      </p>
    </div>
  );
}
