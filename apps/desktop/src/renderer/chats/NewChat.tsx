// New chat (ADR 0013, ADR 0015): the Chats view's main area as a chat app's first screen, where a
// folder opens. A large composer: attach a file of the folder, dictate, send, and one settings
// button (ChatSettings.tsx) for the chat's automation profile (the folder's by default), the model
// with its program and the effort (ADR 0014: the folder's by default, and only programs installed
// and signed in), a workflow (Auto: the folder's default, else the one the lead picks) and, in a
// Git folder, the branch to start from.
// Send starts a chat with the message (`POST /api/projects/<name>/chats`) and opens it. Below, the
// folder's open issues that have no chat yet: picking one starts the chat from it, and links the
// two. An issue picked here may ask for a workflow (Debug for a bug), which is picked if the folder
// has it.

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import type { ListedIssue } from "../../main/trackers";
import { issueLabel } from "../../main/issueRules";
import { ChatConflicts } from "../automation/ChatConflicts";
import { type Preset, profileChoice, useProfile } from "../automation/automation";
import { Button, IconButton } from "../design/Button";
import { useBranchFlow } from "../flow/flow";
import { Icon } from "../design/Icon";
import { Menu } from "../design/Menu";
import { Dictation } from "../dictation/Dictation";
import { useDictated } from "../dictation/useDictated";
import { issueId, workflowFor } from "../issues/issues";
import { useDraft } from "../layout/drafts";
import { useReveal } from "../layout/reveal";
import { label, withAttachments, type Attachment } from "../session/attachments";
import { FilePicker } from "../session/Composer";
import { selectAgent } from "../session/selection";
import { childRepos } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { workflowTitle } from "../workflows/library";
import { problem } from "./api";
import { ChatSettings, type Choice } from "./ChatSettings";
import {
  effortLabel,
  effortsOffered,
  folderDefaults,
  folderProgram,
  modelName,
  modelsOffered,
  offered,
  programLabel,
} from "./models";
import { type NewChatShown, openNewChat, useNewChat } from "./newChatStore";
import { readWorkflows, startChat, type WorkflowChoice } from "./start";

/** How many issue cards are offered. */
export const CARDS = 3;
/** The agents' own branches, which no chat starts from; a chat's on another prefix is known by
 *  the live state. */
const AGENT_BRANCH = /^orch\//;

export function NewChat({
  folder,
  onManageWorkflows,
}: {
  /** The window's folder's name, for the heading until its project is known. */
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
  // work branch.
  const [workflow, setWorkflow] = useDraft("new-chat:workflow", "");
  const [branch, setBranch] = useDraft<string | null>("new-chat:branch", null);
  // In a folder of several repositories, the one that branch is in.
  const [repo, setRepo] = useDraft<string | null>("new-chat:repo", null);
  // The program, model and effort: "", the folder's.
  const [program, setProgram] = useDraft("new-chat:program", "");
  const [model, setModel] = useDraft("new-chat:model", "");
  const [effort, setEffort] = useDraft("new-chat:effort", "");
  // The automation profile of this chat alone: null, the folder's.
  const [ownProfile, setOwnProfile] = useDraft<Preset | null>("new-chat:profile", null);
  const [workflows, setWorkflows] = useState<WorkflowChoice[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  // Why the workflows or the branches could not be read.
  const [noWorkflows, setNoWorkflows] = useState<string | null>(null);
  const [noBranches, setNoBranches] = useState<string | null>(null);
  const [issues, setIssues] = useState<ListedIssue[]>([]);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (shown?.error !== undefined) setError(shown.error);
  }, [shown]);
  // While a dictation writes into the box, it is read-only and can't be sent.
  const dictated = useDictated();
  const { dictating } = dictated;

  // The window's folder is one project (main/folders.ts).
  const project = state?.projects[0];
  const name = project?.name;
  const git = project !== undefined && project.git !== false;
  // What the service starts it from with none picked: the work branch (flow/flow.ts).
  const { flow } = useBranchFlow(name ?? null, starts);
  const base = (git && flow?.repos[0]?.work.branch) || (project?.base_branch ?? "");
  const ofProject = useProfile(name === undefined ? null : { project: name }, starts);
  const { profile } = ofProject;
  const ofChat = useProfile(
    name === undefined || ownProfile === null ? null : { project: name, preset: ownProfile },
    starts,
  );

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
    readWorkflows(name)
      .then((rows) => {
        if (!current) return;
        setWorkflows(rows);
        setNoWorkflows(null);
        setWorkflow((chosen) => (rows.some((row) => row.name === chosen) ? chosen : ""));
      })
      .catch((failure: unknown) => {
        if (!current) return;
        setWorkflows([]);
        setNoWorkflows(problem(failure));
      });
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

  // What it was opened to ask about, once, after what you had written.
  const textApplied = useRef<NewChatShown | null>(null);
  useEffect(() => {
    const about = shown?.text;
    if (about === undefined || textApplied.current === shown) return;
    textApplied.current = shown;
    setText((now) => (now.trim() === "" ? about : now.includes(about.trim()) ? now : `${now.trimEnd()}\n\n${about}`));
  }, [shown]);

  // The branch it was opened on (a pull request's), once; your own pick stays after.
  const branchApplied = useRef<NewChatShown | null>(null);
  useEffect(() => {
    const asked = shown?.branch ?? null;
    if (shown === null || asked === null || branchApplied.current === shown) return;
    branchApplied.current = shown;
    setBranch(asked);
    setRepo(shown.repo);
  }, [shown]);

  const taken = useRef(new Set<string>());
  taken.current = new Set((project?.agents ?? []).flatMap((each) => each.branch || []));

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
          .filter((each) => !AGENT_BRANCH.test(each) && !taken.current.has(each));
        setBranches(own);
        setNoBranches(null);
        setBranch((chosen) => (chosen !== null && own.includes(chosen) ? chosen : null));
      })
      .catch((failure: unknown) => {
        if (!current) return;
        setBranches([]);
        setNoBranches(problem(failure));
      });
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
          const linked = new Set(tracked.links.map(issueId));
          const open = tracked.issues
            .filter((each) => each.state === "open" && !linked.has(issueId(each)))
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

  // A pull request's branch in one repository; the others start from their work branch.
  const inRepo =
    !git && branch !== null && childRepos(project).some((each) => each.name === repo)
      ? { branch, repo: repo! }
      : null;

  const empty = text.trim() === "" && attachments.length === 0 && issue === null;
  const ready = !empty && !busy && !dictating && running && name !== undefined;

  async function send() {
    if (!ready || name === undefined) return;
    setBusy(true);
    setError(null);
    try {
      const id = await startChat(name, withAttachments(text, attachments), {
        issue,
        ...(workflow !== "" && { workflow }),
        ...(git && branch !== null && branch !== base && { branch }),
        ...(inRepo !== null && inRepo),
        // A model or an effort is the shown program's, so that program goes with it.
        ...((picked !== "" || pickedModel !== "" || pickedEffort !== "") && { provider: runsOn }),
        ...(pickedModel !== "" && { model: pickedModel }),
        ...(pickedEffort !== "" && { effort: pickedEffort }),
        ...(profile !== null && ownProfile !== null && { profile: ownProfile }),
      });
      setText("");
      setAttachments([]);
      setOwnProfile(null);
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

  const folderOwn = folderProgram(state, project);
  const shownModel = pickedModel || (defaults?.model ?? "");
  const shownEffort = pickedEffort || (defaults?.effort ?? "");
  const modelWord = shownModel === "" ? "Default" : modelName(provider, shownModel);

  /** Runs the chat on the program's model; the folder's own choice is none of yours. */
  function pickModel(on: string, value: string, isDefault: boolean) {
    setProgram(on === folderOwn ? "" : on);
    setModel(isDefault ? "" : value);
    // An effort carries over where the program has it.
    const has = programs.find((each) => each.name === on)?.efforts ?? [];
    setEffort((now) => (has.includes(now) ? now : ""));
  }

  const modelChoice: Choice = {
    label: "Model",
    value: modelWord,
    note: programLabel(provider, runsOn),
    groups: programs.map((each) => {
      const own = name === undefined ? "" : folderDefaults(state, name, each.name).model;
      return {
        title: programLabel(each, each.name),
        options: modelsOffered(each, own).map(({ value, text }) => ({
          key: value,
          text,
          chosen: each.name === runsOn && text === modelWord,
          pick: () => pickModel(each.name, value, value === own),
        })),
      };
    }),
  };
  const efforts = effortsOffered(provider);
  const workflowChoice: Choice = {
    label: "Workflow",
    value: workflow === "" ? "Auto" : workflowTitle(workflow),
    groups: [
      {
        title: "Workflows",
        options: ["", ...workflows.map((each) => each.name)].map((each) => ({
          key: each,
          text: each === "" ? "Auto" : workflowTitle(each),
          chosen: each === workflow,
          pick: () => setWorkflow(each),
        })),
      },
    ],
    error: noWorkflows,
    more: { text: "Manage workflows…", run: onManageWorkflows },
  };
  const from = branch ?? base;
  const branchChoice: Choice = {
    label: "Branch",
    value: `from ${from}`,
    groups: [
      {
        title: "Branches",
        options: [base, ...branches.filter((each) => each !== base)].map((each) => ({
          key: each,
          text: each,
          chosen: each === from,
          pick: () => setBranch(each === base ? null : each),
        })),
      },
    ],
    error: noBranches,
  };
  // A pull request's branch in one of several repositories, or none.
  const inRepoChoice: Choice | null = inRepo && {
    label: "Branch",
    value: `${inRepo.repo} from ${inRepo.branch}`,
    groups: [
      {
        title: "Branches",
        options: [
          { key: "asked", text: inRepo.branch, chosen: true, pick: () => {} },
          { key: "", text: "The work branch", chosen: false, pick: () => setBranch(null) },
        ],
      },
    ],
  };
  const runsWith =
    programs.length === 0
      ? []
      : [shownModel === "" ? programLabel(provider, runsOn) : modelWord, effortLabel(shownEffort)];

  return (
    <div className="new-chat-screen">
      <h2>What should we work on in {name ?? folder}?</h2>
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
          rows={1}
          value={text}
          ref={dictated.box}
          readOnly={dictated.writing}
          autoFocus
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {(attachments.length > 0 || issue !== null) && (
          <ul className="attachments" aria-label="Attachments">
            {issue !== null && (
              <li className="chip" data-kind="issue">
                {issueLabel(issue.key, issue.repo)} {issue.title}
                <IconButton
                  icon="close"
                  label={`Remove ${issueLabel(issue.key, issue.repo)}`}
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
          <span className="new-chat-end">
            <ChatSettings
              summary={[...runsWith, workflowChoice.value].filter(Boolean).join(" · ")}
              profile={
                profile && profileChoice(profile, ownProfile ?? profile.preset, setOwnProfile)
              }
              conflicts={<ChatConflicts chat={ofChat.profile} project={ofProject} />}
              model={programs.length > 0 ? modelChoice : null}
              effort={
                efforts.length > 0
                  ? {
                      options: efforts.map((each) => [each, effortLabel(each)] as const),
                      value: shownEffort,
                      // The folder's own is no choice of yours; with none, a second press undoes.
                      onChange: (each) =>
                        setEffort(each === (defaults?.effort || pickedEffort) ? "" : each),
                    }
                  : null
              }
              workflow={workflowChoice}
              branch={git && base !== "" ? branchChoice : inRepoChoice}
              picks={shown?.picksWorkflow ? shown : null}
              disabled={state === null}
            />
            <Dictation value={text} onChange={setText} {...dictated.mic} />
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
          <h3>Start from an issue</h3>
          {issues.map((each) => (
            <button
              key={issueId(each)}
              type="button"
              className="issue-card"
              aria-pressed={issue !== null && issueId(issue) === issueId(each)}
              onClick={() => openNewChat(each, workflowFor(each))}
            >
              <span className="issue-card-key">
                {[issueLabel(each.key, each.repo), each.labels[0]].filter(Boolean).join(" · ")}
              </span>
              <span className="issue-card-title">{each.title}</span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}
