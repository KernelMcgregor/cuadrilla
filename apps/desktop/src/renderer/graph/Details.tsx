// The commit picked in History, in a pane on its right, as docs/design/45-history-commit-detail.png
// draws it: its hash, time and subject, its body, who made it, in which chat and on which branch,
// and the files it changed, each of which opens its diff. At a branch's tip it also has what the
// host says of that branch.

import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { CommitDetails, CommitFile } from "../../main/commit";
import type { GraphBranch, GraphCommit } from "../../main/git";
import { splitMessage } from "../changes/message";
import { Button, IconButton } from "../design/Button";
import { Counts } from "../design/Counts";
import { Icon } from "../design/Icon";
import { Markdown } from "../design/Markdown";
import { Menu, type MenuItem } from "../design/Menu";
import { BranchFacts } from "../source/BranchFacts";
import { KIND, SHOWN } from "../source/Changes";
import { usePulls } from "../source/Pulls";
import { useBranchChecks } from "../source/polled";
import type { LiveState } from "../tasks/state";
import { Author } from "./Author";
import type { ShownChat } from "./Filters";
import { longWhen } from "./when";
import type { Maker, Unsettled } from "./whose";

const SYNC = { outgoing: "to push", incoming: "to pull" } as const;

/** The commits read so far: one never changes, so it is read once. */
export type Known = Map<string, CommitDetails>;

/** Must be keyed by the commit. */
export function Details({
  commit,
  maker,
  chat,
  tips,
  state,
  repo,
  known,
  returned,
  items,
  onPick,
  onOpenChat,
  onClose,
}: {
  commit: GraphCommit;
  maker: Maker | Unsettled | undefined;
  chat: ShownChat | undefined;
  /** The local branches it is the last commit of. */
  tips: readonly GraphBranch[];
  state: LiveState;
  repo?: string;
  known: Known;
  /** The file whose diff was just closed: it gets the focus back. */
  returned: string | null;
  /** What its menu has besides copying. */
  items: MenuItem[];
  onPick(file: CommitFile, details: CommitDetails): void;
  onOpenChat(chatId: string): void;
  onClose(): void;
}) {
  // Undefined while it is read, null when it can't be.
  const [details, setDetails] = useState<CommitDetails | null | undefined>(known.get(commit.hash));
  useEffect(() => {
    if (known.has(commit.hash)) return;
    let gone = false;
    window.openfleet.git
      .commitDetails(commit.hash, repo)
      .catch(() => null)
      .then((read) => {
        if (read !== null) known.set(commit.hash, read);
        if (!gone) setDetails(read);
      });
    return () => {
      gone = true;
    };
  }, [commit.hash, repo, known]);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (returned !== null) back.current?.focus();
  }, [returned]);

  const files = details?.files ?? [];
  const { subject, body } = splitMessage(details?.message ?? commit.message);
  const agent = typeof maker === "object" ? maker.agent : undefined;
  const chatId = chat?.id ?? agent?.chatId;
  // Its own branch has a line of its own.
  const refs = commit.refs.filter(({ kind, name }) => kind === "tag" || name !== commit.branch);
  const copy = (text: string) => void navigator.clipboard?.writeText(text);
  return (
    <>
      <header>
        <p>
          <code title={commit.hash}>{commit.hash.slice(0, 7)}</code>
          <time
            dateTime={commit.committerDate}
            title={new Date(commit.committerDate).toLocaleString()}
          >
            {longWhen(commit.committerDate)}
          </time>
          {commit.sync !== null && <span>{SYNC[commit.sync]}</span>}
          <IconButton icon="close" label="Close the commit" onClick={onClose} />
        </p>
        <h3>{subject || "No message"}</h3>
      </header>
      <div className="commit-about">
        {body !== "" && (
          <div className="commit-body">
            <Markdown text={body} />
          </div>
        )}
        <dl>
          <Fact name={agent === undefined && typeof maker === "object" ? "Author" : "Agent"}>
            <Author maker={maker} />
          </Fact>
          {chat !== undefined && (
            <Fact name="Chat">
              <span className="lane-dot" data-lane={chat.colour} />
              <span className="name">{chat.title}</span>
            </Fact>
          )}
          <Fact name="Branch">
            <code>{commit.branch}</code>
          </Fact>
          {repo !== undefined && <Fact name="Repo">{repo}</Fact>}
          {refs.length > 0 && (
            <Fact name="Also at">
              {refs.map(({ kind, name }) => (
                <span key={`${kind}:${name}`} className="ref">
                  {name}
                </span>
              ))}
            </Fact>
          )}
          {tips.length > 0 && <Tips tips={tips} state={state} repo={repo} />}
        </dl>
        {details === undefined && <p className="quiet">Reading the commit…</p>}
        {details === null && (
          <p className="source-error" role="alert">
            This commit can&rsquo;t be read.
          </p>
        )}
        {details && files.length === 0 && <p className="quiet">No files changed.</p>}
        {details && files.length > 0 && (
          <section aria-label="Files">
            <h4>Files</h4>
            <ul aria-label="Files changed">
              {files.slice(0, SHOWN).map((file) => {
                const { path, from, kind, added, removed } = file;
                return (
                  <li key={path}>
                    <button
                      type="button"
                      title={`${KIND[kind]}: ${from === null ? path : `${from} → ${path}`}`}
                      ref={path === returned ? back : undefined}
                      onClick={() => onPick(file, details)}
                    >
                      <Icon name="document" size="sm" />
                      <code>{path}</code>
                    </button>
                    {added !== null && removed !== null ? (
                      <Counts added={added} removed={removed} />
                    ) : (
                      <span className="quiet">{KIND[kind]}</span>
                    )}
                  </li>
                );
              })}
              {files.length > SHOWN && <li className="quiet">and {files.length - SHOWN} more</li>}
            </ul>
          </section>
        )}
        <div className="commit-actions">
          {chatId !== undefined && <Button onClick={() => onOpenChat(chatId)}>Open the chat</Button>}
          {details && files.length > 0 && (
            <Button onClick={() => onPick(files[0], details)}>Show the diff</Button>
          )}
          <Menu
            label="More for this commit"
            items={[
              ...items,
              ["Copy hash", () => copy(commit.hash)],
              ["Copy message", () => copy(details?.message ?? commit.message)],
            ]}
          />
        </div>
      </div>
    </>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Each branch's pull request, review and checks; nothing of one the host says nothing of. */
function Tips({
  tips,
  state,
  repo,
}: {
  tips: readonly GraphBranch[];
  state: LiveState;
  repo?: string;
}) {
  const project = state.projects[0]?.name ?? null;
  const [pulls] = usePulls(project, repo);
  const checks = useBranchChecks(state, project, repo);
  const found = tips.flatMap(({ name, upstream }) => {
    // Its name on the remote, which its pull request has.
    const pushed = upstream?.slice(upstream.indexOf("/") + 1) ?? name;
    const pull = pulls?.ok ? pulls.pulls.find(({ branch }) => branch === pushed) : undefined;
    const known = checks[name] !== undefined && checks[name] !== "unknown";
    return pull !== undefined || known ? [{ name, pull, checks: checks[name] }] : [];
  });
  return found.map(({ name, ...facts }) => (
    <Fact key={name} name="On the host">
      {tips.length > 1 && <code>{name}</code>}
      <BranchFacts {...facts} />
    </Fact>
  ));
}
