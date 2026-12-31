// New pull request (docs/design/53): a dialog that opens one from any branch into any other, in the
// repository or each one ticked of a folder that holds several, with no chat behind it. It shows what
// each would bring, and the lead's program drafts the title and the description when asked. The
// service reads the branches and opens them (core/new_pull.py in services/agentd).

import { useEffect, useRef, useState, type FormEvent } from "react";

import { problem } from "../chats/api";
import { Description, saidOf, type Pull } from "../chats/OpenPull";
import { Button, IconButton } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { Field } from "../design/Field";
import { Icon } from "../design/Icon";
import { Select } from "../design/Select";
import { Switch } from "../design/Switch";
import { gitChanged } from "./changed";

interface Commit {
  commit: string;
  subject: string;
}

export interface NewPullRepo {
  /** Null for the folder's own. */
  name: string | null;
  /** The last of them, the oldest first; `count`: how many there are. */
  commits: Commit[];
  count: number;
  files: number;
  /** Commits of the branch here that aren't pushed, so stay out. */
  unpushed: number;
  /** The remote lacks the branch, which is pushed first. */
  push: boolean;
  /** The open one there is between the two. */
  pull_request: Pull | null;
  /** Why there is nothing to open, in a few words. */
  blocked: string | null;
  /** Why that can't be told. */
  error: string | null;
  /** From the repository's work branch into its release branch (Settings > Branch flow). */
  release: boolean;
}

export interface NewPullOptions {
  head: string | null;
  base: string | null;
  branches: string[];
  bases: string[];
  /** The repositories whose remote gave no answer. */
  unfetched: (string | null)[];
  repos: NewPullRepo[];
}

/** How many commits show before "show all". */
const FEW = 4;

const pathOf = (project: string) => `/api/projects/${encodeURIComponent(project)}/new-pull-request`;
const keyOf = (repo: NewPullRepo) => repo.name ?? "";
const many = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

interface Line extends Commit {
  repo: string | null;
}

/** The commits of these repositories, a repository after the other; at most `limit` of them, as
 *  many of each as there is room for. */
export function linesOf(repos: readonly NewPullRepo[], limit = Infinity): Line[] {
  const taken = repos.map(() => 0);
  let left = Math.min(
    limit,
    repos.reduce((sum, repo) => sum + repo.commits.length, 0),
  );
  while (left > 0) {
    repos.forEach((repo, at) => {
      if (left === 0 || taken[at] === repo.commits.length) return;
      taken[at]++;
      left--;
    });
  }
  return repos.flatMap((repo, at) =>
    repo.commits.slice(0, taken[at]).map((commit) => ({ ...commit, repo: repo.name })),
  );
}

/** The button in Source control that opens the dialog. */
export function NewPullButton({ onOpen }: { onOpen(): void }) {
  return <IconButton icon="pull" label="New pull request" onClick={onOpen} />;
}

interface Pair {
  head: string | null;
  base: string | null;
}

/** What there is to open between the two branches: as last fetched at once, then as the remotes
 *  have them, which are asked once. */
function useOptions(project: string, pair: Pair) {
  const [options, setOptions] = useState<NewPullOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(true);
  const [asked, setAsked] = useState(0);
  const fetched = useRef(false);
  const { head, base } = pair;
  useEffect(() => {
    let gone = false;
    const read = async (fetch: boolean) => {
      const query = new URLSearchParams();
      if (head !== null) query.set("head", head);
      if (base !== null) query.set("base", base);
      if (fetch) query.set("fetch", "1");
      const text = query.toString();
      const found = await window.openfleet.agentd.call(
        "GET",
        pathOf(project) + (text === "" ? "" : `?${text}`),
      );
      if (!gone) setOptions(found as NewPullOptions);
    };
    void (async () => {
      setReading(true);
      setError(null);
      try {
        await read(false);
        if (gone) return;
        setReading(false);
        if (fetched.current) return;
        await read(true);
        if (!gone) fetched.current = true;
      } catch (failure) {
        if (gone) return;
        setReading(false);
        setError(problem(failure));
      }
    })();
    return () => {
      gone = true;
    };
  }, [project, head, base, asked]);
  return { options, error, reading, again: () => setAsked((n) => n + 1) };
}

export function NewPullDialog({
  project,
  only,
  onClose,
}: {
  project: string;
  /** The repository it was opened in: the others start unticked. */
  only?: string;
  onClose(): void;
}) {
  const [pair, setPair] = useState<Pair>({ head: null, base: null });
  const { options, error, reading, again } = useOptions(project, pair);
  /** What was ticked and unticked here. */
  const [ticks, setTicks] = useState<Readonly<Record<string, boolean>>>({});
  const [all, setAll] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [drafted, setDrafted] = useState<{ title: string; body: string; of: string } | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [failed, setFailed] = useState<Record<string, string>>({});
  /** Those this dialog opened. */
  const [opened, setOpened] = useState<Record<string, Pull>>({});
  const [sending, setSending] = useState(false);

  const head = pair.head ?? options?.head ?? "";
  const base = pair.base ?? options?.base ?? "";
  // Those with something to bring first.
  const repos = (options?.repos ?? []).toSorted(
    (a, b) => Number(a.blocked !== null) - Number(b.blocked !== null),
  );
  const several = repos.some((repo) => repo.name !== null);
  const there = (repo: NewPullRepo) => opened[keyOf(repo)] ?? repo.pull_request;
  const canOpen = (repo: NewPullRepo) =>
    there(repo) === null && repo.blocked === null && repo.error === null;
  const isTicked = (key: string) => ticks[key] ?? (only === undefined || key === only);
  const picked = repos.filter((repo) => canOpen(repo) && isTicked(keyOf(repo)));
  const busy = sending || drafting;
  const ready = picked.length > 0 && title.trim() !== "" && !reading && !busy;

  const total = picked.reduce((sum, repo) => sum + repo.count, 0);
  const lines = linesOf(picked, all ? Infinity : FEW);

  // What a draft was made of: the branches and the repositories.
  const of = JSON.stringify([head, base, picked.map(keyOf)]);
  /** The owner wrote it, so a draft leaves it. */
  const wrote = {
    title: title.trim() !== "" && title !== drafted?.title,
    body: body.trim() !== "" && body !== drafted?.body,
  };

  function choose(next: Partial<Pair>) {
    setPair({ head: head || null, base: base || null, ...next });
    setFailed({});
    setOpened({});
    setDraftError(null);
  }

  async function askLead() {
    setDrafting(true);
    setDraftError(null);
    const names = picked.flatMap((repo) => repo.name ?? []);
    try {
      const made = (await window.openfleet.agentd.call("POST", `${pathOf(project)}/draft`, {
        head,
        base,
        ...(several ? { repos: names } : {}),
      })) as { title: string; body: string };
      if (!wrote.title) setTitle(made.title);
      if (!wrote.body) setBody(made.body);
      setDrafted({ ...made, of });
    } catch (failure) {
      setDraftError(problem(failure));
    } finally {
      setDrafting(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setSending(true);
    setFailed({});
    let refused = false;
    for (const repo of picked) {
      const key = keyOf(repo);
      const asked = { head, base, title: title.trim(), body, draft };
      try {
        const reply = (await window.openfleet.agentd.call(
          "POST",
          pathOf(project),
          repo.name === null ? asked : { ...asked, repo: repo.name },
        )) as { pull_request: Pull };
        setOpened((now) => ({ ...now, [key]: reply.pull_request }));
        // The list has it at once, not when the host is next looked at.
        await window.openfleet.git.pulls(project, repo.name ?? undefined, true).catch(() => {});
      } catch (failure) {
        refused = true;
        setFailed((now) => ({ ...now, [key]: problem(failure) }));
      }
    }
    setSending(false);
    gitChanged();
    if (!refused) onClose();
  }

  // While it is being sent, the dialog stays: closing it would lose the service's answer.
  const close = () => {
    if (!sending) onClose();
  };

  const branchPick = (label: string, value: string, names: readonly string[], key: keyof Pair) => (
    <span className="pull-branch">
      <Icon name="source" size="sm" />
      <Select
        aria-label={label}
        value={value}
        disabled={busy || options === null}
        onChange={(event) => choose({ [key]: event.target.value })}
      >
        {!names.includes(value) && <option value={value}>{value || "Pick a branch"}</option>}
        {names.map((name) => (
          <option key={name}>{name}</option>
        ))}
      </Select>
    </span>
  );

  const unfetched = options?.unfetched ?? [];
  return (
    <Dialog title="New pull request" size="wide" onClose={close}>
      <form className="open-pull new-pull" onSubmit={(event) => void submit(event)}>
        <div className="pair">
          <span>From</span>
          {branchPick("From branch", head, options?.branches ?? [], "head")}
          <Icon name="forward" size="sm" />
          <span>into</span>
          {branchPick("Into branch", base, options?.bases ?? [], "base")}
          {repos.some((repo) => repo.release) && (
            <span className="release-flow">Release: your branch flow</span>
          )}
        </div>
        {error !== null && (
          <p className="error" role="alert">
            {error}{" "}
            <Button onClick={again} disabled={busy}>
              Try again
            </Button>
          </p>
        )}
        {options === null && error === null && (
          <p className="placeholder">Reading the branches…</p>
        )}
        {unfetched.length > 0 && (
          <p className="note" role="alert">
            Couldn't fetch{" "}
            {new Intl.ListFormat("en").format(unfetched.map((name) => name ?? project))}: this is what
            was there at the last fetch.
          </p>
        )}
        {repos.map((repo) => {
          const key = keyOf(repo);
          const name = repo.name ?? project;
          const pull = there(repo);
          const wrong = failed[key] ?? repo.error;
          return (
            <div
              key={key}
              className="open-pull-repo"
              role="group"
              aria-label={name}
              data-off={pull === null && !canOpen(repo)}
            >
              <div className="line">
                {several && (
                  <input
                    type="checkbox"
                    aria-label={name}
                    checked={picked.includes(repo)}
                    disabled={busy || !canOpen(repo)}
                    onChange={(event) => setTicks((now) => ({ ...now, [key]: event.target.checked }))}
                  />
                )}
                <Icon name="folder" size="sm" />
                <strong>{name}</strong>
                {head !== "" && base !== "" && (
                  <>
                    <code title={head}>{head}</code>
                    <Icon name="forward" size="sm" />
                    <code title={base}>{base}</code>
                  </>
                )}
                <Facts repo={repo} pull={pull} />
              </div>
              {wrong !== null && wrong !== undefined && (
                <p className="error" role="alert">
                  {wrong}
                </p>
              )}
            </div>
          );
        })}
        {lines.length > 0 && (
          <section className="brings" aria-label="What it brings">
            <header>
              <h3>What it brings · {many(total, "commit")}</h3>
              {(all || total > FEW) && (
                <button type="button" aria-expanded={all} onClick={() => setAll(!all)}>
                  {all ? "show fewer" : "show all"}
                </button>
              )}
            </header>
            <ul data-all={all || undefined}>
              {lines.map(({ commit, subject, repo }) => (
                <li key={`${repo ?? ""}:${commit}`}>
                  <Icon name="commit" size="sm" />
                  <code>{commit}</code>
                  <span className="subject" title={subject}>
                    {subject}
                  </span>
                  {repo !== null && <span className="repo">{repo}</span>}
                </li>
              ))}
              {all && total > lines.length && (
                <li className="more">and {many(total - lines.length, "older commit")}</li>
              )}
            </ul>
          </section>
        )}
        <Field label="Title">
          <input
            value={title}
            maxLength={256}
            disabled={busy}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Description
          text={body}
          disabled={busy}
          onChange={setBody}
          aside={
            drafted?.of === of ? (
              <span className="drafted">
                <Icon name="happened" size="sm" />
                Drafted by Lead from the commits
              </span>
            ) : (
              <Button
                disabled={busy || reading || picked.length === 0 || (wrote.title && wrote.body)}
                title={
                  wrote.title && wrote.body
                    ? "Empty the title or the description to have it drafted."
                    : undefined
                }
                onClick={() => void askLead()}
              >
                <Icon name="happened" size="sm" />
                {drafting ? "Drafting…" : "Draft with Lead"}
              </Button>
            )
          }
        />
        {draftError !== null && (
          <p className="error" role="alert">
            {draftError}
          </p>
        )}
        <div className="foot">
          <label>
            <Switch label="Draft" on={draft} disabled={busy} onChange={setDraft} />
            Draft
          </label>
          <Button onClick={close} disabled={sending}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={!ready}>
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

/** "7 commits  12 files", and what is not pushed, so stays out; or why there is nothing to open. */
function Facts({ repo, pull }: { repo: NewPullRepo; pull: Pull | null }) {
  if (pull !== null) return <span className="facts">{saidOf([pull])}</span>;
  if (repo.blocked !== null) return <span className="facts">{repo.blocked}</span>;
  if (repo.error !== null) return null;
  return (
    <span className="facts">
      {repo.unpushed > 0 && <span>{many(repo.unpushed, "commit")} not pushed, left out</span>}
      {repo.push && <span>pushed first</span>}
      <span>{many(repo.count, "commit")}</span>
      <span>{many(repo.files, "file")}</span>
    </span>
  );
}
