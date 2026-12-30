// Open PR, in the chat's header (docs/design/35): a dialog that opens this branch's pull request
// into a base, one for each repository picked in a folder of several, with a title and a
// description drafted from the chat. The service drafts, pushes and opens (core/open_pr.py in
// services/agentd). Once there is one, the button is its number and state, and shows its tab.

import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";

import { Button, IconButton, type ButtonVariant } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { Field } from "../design/Field";
import { Icon } from "../design/Icon";
import { Markdown } from "../design/Markdown";
import { Select } from "../design/Select";
import { Switch } from "../design/Switch";
import { useReveal } from "../layout/reveal";
import { chatPath, chatsChanged, problem, useChatChanges } from "./api";
import type { ListedChat } from "./list";
import { shortBranch } from "../source/shortBranch";

interface Pull {
  number: number | null;
  url: string;
  state: string;
  draft: boolean;
}

export interface RepoDraft {
  /** Null for the folder's only one. */
  name: string | null;
  branch: string;
  /** Null when there is none to suggest. */
  base: string | null;
  branches: string[];
  files: number;
  added: number;
  removed: number;
  commits: number;
  uncommitted: number;
  pull_request: Pull | null;
  /** Why none can be opened now. */
  blocked: string | null;
}

export interface Drafts {
  title: string;
  body: string;
  repos: RepoDraft[];
}

/** Each read asks the host, so a busy chat's every step makes none: its commits show within this. */
const READ_MS = 60_000;

const pathOf = (project: string, chatId: string) => `${chatPath(project, chatId)}/pull-request`;

/** What the chat's pull requests would say, and those there are; null until it is read. What is
 *  shown stays when a later read fails. */
function useDrafts(project: string, chat: ListedChat): Drafts | null {
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const changes = useChatChanges();
  useEffect(() => {
    let latest = 0;
    let gone = false;
    const read = () => {
      const ticket = ++latest;
      window.openfleet.agentd.call("GET", pathOf(project, chat.id)).then(
        (found) => {
          if (!gone && ticket === latest && Array.isArray((found as Drafts | null)?.repos))
            setDrafts(found as Drafts);
        },
        () => {},
      );
    };
    read();
    const timer = setInterval(read, READ_MS);
    window.addEventListener("focus", read);
    return () => {
      gone = true;
      clearInterval(timer);
      window.removeEventListener("focus", read);
    };
  }, [project, chat.id, chat.state, changes]);
  return drafts;
}

/** The pull request the repository has; one that was closed leaves room for another. */
const pullOf = ({ pull_request: pull }: RepoDraft): Pull | null =>
  pull === null || pull.state === "closed" ? null : pull;

/** Whether the chat has work there that could go into one. */
const hasWork = (repo: RepoDraft) =>
  pullOf(repo) === null && repo.branches.length > 0 && repo.commits + repo.uncommitted > 0;

const stateOf = ({ state, draft }: Pull) => (draft && state === "open" ? "draft" : state);

/** "PR #7 · open"; "PR #7, #9 · open"; "PR #7 merged, #9 open"; "PR · open" without a number. */
function said(pulls: readonly Pull[]): string {
  const numbers = pulls.flatMap(({ number }) => (number === null ? [] : `#${number}`));
  const states = [...new Set(pulls.map(stateOf))];
  if (states.length === 1) return `${["PR", numbers.join(", ")].filter(Boolean).join(" ")} · ${states[0]}`;
  const each = pulls.map((pull) => [pull.number !== null && `#${pull.number}`, stateOf(pull)]);
  return `PR ${each.map((words) => words.filter(Boolean).join(" ")).join(", ")}`;
}

export function OpenPull({
  chat,
  project,
  variant,
}: {
  chat: ListedChat;
  project: string;
  variant?: ButtonVariant;
}) {
  const drafts = useDrafts(project, chat);
  const reveal = useReveal();
  const [asking, setAsking] = useState(false);
  if (drafts === null) return null;
  const work = drafts.repos.some(hasWork);
  const pulls = drafts.repos.flatMap((repo) => pullOf(repo) ?? []);
  return (
    <>
      {/* One button for both: the focus the dialog gives back stays when it becomes the number. */}
      {(work || pulls.length > 0) && (
        <Button variant={variant} onClick={() => (work ? setAsking(true) : reveal("pr"))}>
          {work ? "Open PR" : said(pulls)}
        </Button>
      )}
      {/* Outside the header, whose styles are for its own title, chips and buttons. */}
      {asking &&
        createPortal(
          <OpenPullDialog
            path={pathOf(project, chat.id)}
            project={project}
            drafts={drafts}
            onClose={() => setAsking(false)}
          />,
          document.body,
        )}
    </>
  );
}

/** Lands the chat's commits, from outside the chat: today with a pull request for each repository,
 *  or by the tab of the ones there are. It asks the host only once it is pressed. */
export function Land({
  project,
  chatId,
  title,
  onShowPull,
}: {
  project: string;
  chatId: string;
  /** The chat's, as several may be open at once. */
  title: string;
  onShowPull(): void;
}) {
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = pathOf(project, chatId);
  async function start() {
    setBusy(true);
    setError(null);
    try {
      const found = (await window.openfleet.agentd.call("GET", path)) as Drafts | null;
      const repos = Array.isArray(found?.repos) ? found.repos : [];
      if (repos.some(hasWork)) setDrafts(found);
      else if (repos.some((repo) => pullOf(repo) !== null)) onShowPull();
      else setError("There is nothing to open a pull request from.");
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button aria-label={`Land ${title}`} disabled={busy} onClick={() => void start()}>
        Land
      </Button>
      {error !== null && (
        <p className="source-error" role="alert">
          {error}
        </p>
      )}
      {drafts !== null &&
        createPortal(
          <OpenPullDialog
            path={path}
            project={project}
            drafts={drafts}
            onClose={() => setDrafts(null)}
          />,
          document.body,
        )}
    </>
  );
}

/** What a repository's row is known by: its name, or "" for the only one. */
const keyOf = (repo: RepoDraft) => repo.name ?? "";

function OpenPullDialog({
  path,
  project,
  drafts,
  onClose,
}: {
  path: string;
  project: string;
  drafts: Drafts;
  onClose(): void;
}) {
  const [title, setTitle] = useState(drafts.title);
  const [body, setBody] = useState(drafts.body);
  const [draft, setDraft] = useState(false);
  const [bases, setBases] = useState<Record<string, string>>({});
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState<Record<string, string>>({});
  /** Those this dialog opened, before the service is read again. */
  const [opened, setOpened] = useState<Record<string, Pull>>({});
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // At first, and after a send that failed: a field that was disabled lost the focus.
  useEffect(() => {
    if (!sending) input.current?.focus();
  }, [sending]);

  const repos = drafts.repos.filter((repo) => pullOf(repo) !== null || hasWork(repo));
  const several = repos.some((repo) => repo.name !== null);
  const baseOf = (repo: RepoDraft) => bases[keyOf(repo)] ?? repo.base ?? "";
  const there = (repo: RepoDraft) => opened[keyOf(repo)] ?? pullOf(repo);
  const picked = repos.filter(
    (repo) => there(repo) === null && repo.blocked === null && !left.has(keyOf(repo)),
  );
  const ready = picked.length > 0 && title.trim() !== "" && picked.every((repo) => baseOf(repo));

  function pick(key: string, on: boolean) {
    const next = new Set(left);
    if (on) next.delete(key);
    else next.add(key);
    setLeft(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || sending) return;
    setSending(true);
    setFailed({});
    let refused = false;
    for (const repo of picked) {
      const key = keyOf(repo);
      const asked = { base: baseOf(repo), title: title.trim(), body, draft };
      try {
        const reply = (await window.openfleet.agentd.call(
          "POST",
          path,
          repo.name === null ? asked : { ...asked, repo: repo.name },
        )) as { pull_request: Pull };
        setOpened((all) => ({ ...all, [key]: reply.pull_request }));
      } catch (failure) {
        refused = true;
        setFailed((all) => ({ ...all, [key]: problem(failure) }));
      }
    }
    setSending(false);
    chatsChanged(); // the header, the list and the review read the pull requests again
    if (!refused) onClose();
  }

  // While it is being sent, the dialog stays: closing it would lose the service's answer.
  const close = () => {
    if (!sending) onClose();
  };

  return (
    <Dialog title="Open pull request" size="wide" onClose={close}>
      <form className="open-pull" onSubmit={(event) => void submit(event)}>
        {repos.map((repo) => {
          const key = keyOf(repo);
          const pull = there(repo);
          const error = failed[key] ?? (pull === null ? repo.blocked : null);
          const name = repo.name ?? project;
          return (
            <div key={key} className="open-pull-repo" role="group" aria-label={name}>
              <div className="line">
                {several && (
                  <input
                    type="checkbox"
                    aria-label={name}
                    checked={picked.includes(repo)}
                    disabled={sending || pull !== null || repo.blocked !== null}
                    onChange={(event) => pick(key, event.target.checked)}
                  />
                )}
                <Icon name="folder" size="sm" />
                <strong>{name}</strong>
                <code title={repo.branch}>{shortBranch(repo.branch)}</code>
                {pull === null && (
                  <>
                    <Icon name="forward" size="sm" />
                    <Select
                      aria-label={several ? `Base branch in ${name}` : "Base branch"}
                      value={baseOf(repo)}
                      disabled={sending || repo.blocked !== null}
                      onChange={(event) =>
                        setBases((all) => ({ ...all, [key]: event.target.value }))
                      }
                    >
                      {baseOf(repo) === "" && <option value="">Pick a branch</option>}
                      {repo.branches.map((branch) => (
                        <option key={branch}>{branch}</option>
                      ))}
                    </Select>
                  </>
                )}
                <span className="facts">{pull === null ? facts(repo) : said([pull])}</span>
              </div>
              {error !== null && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
            </div>
          );
        })}
        <Field label="Title">
          <input
            ref={input}
            value={title}
            maxLength={256}
            disabled={sending}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Description text={body} disabled={sending} onChange={setBody} />
        <div className="foot">
          <label>
            <Switch label="Draft" on={draft} disabled={sending} onChange={setDraft} />
            Draft
          </label>
          <Button onClick={close} disabled={sending}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={!ready || sending}>
            {sending
              ? "Opening…"
              : picked.length > 1
                ? `Open ${picked.length} pull requests`
                : "Open pull request"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** "3 files · +103 −2", and what is not committed, so stays out. */
function facts({ files, added, removed, uncommitted }: RepoDraft): string {
  const changed = `${files} ${files === 1 ? "file" : "files"} · +${added} −${removed}`;
  return uncommitted > 0 ? `${changed} · ${uncommitted} not committed` : changed;
}

/** Drawn as Markdown; a click on it, or its button, edits the source, in a box of the same size. */
function Description({
  text,
  disabled,
  onChange,
}: {
  text: string;
  disabled: boolean;
  onChange(text: string): void;
}) {
  const [editing, setEditing] = useState(false);
  if (editing && !disabled) {
    return (
      <Field label="Description">
        <textarea
          autoFocus
          value={text}
          onChange={(event) => onChange(event.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation(); // it ends the edit, not the dialog
            setEditing(false);
          }}
        />
      </Field>
    );
  }
  return (
    <div className="ui-field">
      Description
      <div className="description">
        <div
          className="drawn"
          onClick={(event) => {
            if (!(event.target as Element).closest("a")) setEditing(true);
          }}
        >
          <Markdown text={text} />
        </div>
        <IconButton
          icon="rename"
          label="Edit description"
          disabled={disabled}
          onClick={() => setEditing(true)}
        />
      </div>
    </div>
  );
}
