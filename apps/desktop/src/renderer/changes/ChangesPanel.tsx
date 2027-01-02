// The open chat's Changes tab (ADR 0015), as docs/design/05-tab-changes.png draws it: the files
// its branch changes against the base branch, by folder, by the agent they are of, or by the
// commits that changed them, and the diff of the one picked. A file is of the agent whose
// worktree it is in or, where several share one, whose owned paths cover it (team.ts,
// `agentOfFile`). A change can be asked of the file, or a line of its diff commented on, in a
// message to that agent (ask.ts). In a repository a file can be
// reverted to its base (`code/revert`, core/code_view.py in services/agentd). In a folder
// without Git, what the chat changed in its copy, where one file can be undone and the changes
// applied to the folder (core/folders.py). In a folder of several repositories (ADR 0024) it is
// both: each repository's files, reverted in it, and the folder's other files, which are applied.
// While something is not committed and no agent is at work, its files and hunks are ticked and
// committed here instead (CommitPanel.tsx, screen 34), with the files already committed below.

import { Fragment, useContext, useEffect, useRef, useState } from "react";

import { type DiffFile, splitDiff } from "../../main/diff";
import { problem } from "../chats/api";
import { NoChat } from "../chats/NoChat";
import { useOpenChat, type OpenChat } from "../chats/open";
import { Avatar } from "../design/Avatar";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Icon } from "../design/Icon";
import { List, ListRow } from "../design/List";
import { Menu, type MenuItem } from "../design/Menu";
import { Segmented } from "../design/Segmented";
import { agentOfFile, looks, members } from "../team/team";
import { askMessage } from "./ask";
import {
  branchLine,
  byCommit,
  byFolder,
  ChangesContext,
  type ChangedFile,
  type ChangeList,
  type OpenChanges,
  repoOf,
  useEveryOwner,
  written,
} from "./changes";
import { CommitForm, CommitRows, Hunks } from "./CommitPanel";
import { Apply, FolderFiles, useCopy } from "./copy";
import { Lines, Meta, type Send, SendForm, useSend } from "./parts";
import { openChange, usePicked } from "./selection";
import { useUncommitted } from "./uncommitted";

export function ChangesPanel() {
  const chat = useOpenChat();
  const open = useContext(ChangesContext);
  if (chat === null || open === null) {
    return <NoChat>A chat's changes show here.</NoChat>;
  }
  if (open.owner === null) {
    return <p className="pane-state">No changes yet.</p>;
  }
  return <Changes key={chat.id} chat={chat} open={open} owner={open.owner} />;
}

function Changes({ chat, open, owner }: { chat: OpenChat; open: OpenChanges; owner: string }) {
  const { commits, error, refresh } = open;
  // `only`: the repository whose files alone show, picked in the chat's header.
  const { path: picked, repo: only } = usePicked(chat.id);
  const pick = (file: string | null, of: string) => openChange(chat.id, file, of, only);
  const repos = open.changes?.repos ?? [];
  const listed = (files: readonly ChangedFile[]) =>
    only === null ? files : files.filter((each) => repoOf(each.path, [{ name: only }]) !== null);
  // Whether the file is in a repository's worktree: reverted there, not applied to the folder.
  const inGit = (each: string) => chat.git || repoOf(each, repos) !== null;
  // What an agent at work has not committed is still being written: it is chosen from once the
  // chat is at rest.
  const atRest = !chat.team.some((each) => ["running", "waiting"].includes(each.status));
  const choosing = useUncommitted(
    owner,
    atRest && (chat.git || repos.length > 0),
    open.changes,
    picked,
    refresh,
    only,
  );
  // The tab opens once it is known which of its looks applies.
  const opened = useRef(false);
  if (open.changes !== null && !choosing.reading) opened.current = true;
  const changes = opened.current ? open.changes : null;
  const files = listed(changes?.files ?? []);
  const toCommit = choosing.list?.repos.flatMap((repo) => repo.files) ?? [];
  const choose = toCommit.length > 0;
  const folders = byFolder(files);
  const path = picked ?? toCommit[0]?.path ?? folders[0]?.[1][0].path ?? null;
  const uncommitted = toCommit.find((each) => each.path === path) ?? null;
  const file = uncommitted ?? changes?.files.find((each) => each.path === path) ?? null;
  const copy = useCopy(chat, owner, refresh);
  // The copy is the lead's.
  const inCopy = !chat.git && owner === chat.id;
  const loose = files.filter((each) => !inGit(each.path)).map((each) => each.path);
  // Before its first turn has made it, there is no worktree to read.
  const starting =
    changes === null && chat.team.some((each) => ["running", "waiting", "new"].includes(each.status));
  const team = members(chat.id, chat.team, []);
  const nameOf = (id: string) => team.find((each) => each.id === id)?.name ?? id;
  const colours = looks(team, chat.id);
  const several = chat.team.length > 1;
  // Whom the picked file's messages go to.
  const of = path === null ? owner : agentOfFile(path, owner, chat.team);
  const send = useSend(of, nameOf(of));
  const [group, setGroup] = useState<Group>("file");
  const every = useEveryOwner(chat, owner, changes, group === "agent");
  // Beside what is to be committed: what the branch has already, and the folder's other files.
  const others = files.filter(({ path: each }) => !toCommit.some((f) => f.path === each));
  const rest = (
    [
      ["Committed", others.filter((each) => inGit(each.path))],
      ["Other files", others.filter((each) => !inGit(each.path))],
    ] as const
  ).filter(([, files]) => files.length > 0);
  /** `place`: the agent whose worktree they are in. `whole`: named with their folder. */
  const rows = (label: string, files: readonly ChangedFile[], place: string, whole = false) => (
    <List label={label}>
      {files.map((each) => {
        const by = agentOfFile(each.path, place, chat.team);
        return (
          <ListRow
            key={each.path}
            title={whole ? written(each.path, repos) : (each.path.split("/").at(-1) ?? each.path)}
            leading={<Icon name="document" size="sm" />}
            selected={place === owner && each.path === path}
            meta={
              <>
                {several && (
                  <Avatar name={nameOf(by)} look={colours.get(by) ?? 0} size="sm" named />
                )}
                <Meta file={each} />
              </>
            }
            onClick={() => pick(each.path, place)}
          />
        );
      })}
    </List>
  );
  // The diff in one column, or the file before and after side by side.
  const [view, setView] = useState<View>("unified");
  // The change being asked of the picked file, while it is written.
  const [asking, setAsking] = useState<string | null>(null);
  useEffect(() => setAsking(null), [path, owner]);
  const forget = send.forget;
  useEffect(() => forget(), [path, owner, forget]);

  return (
    <div className="changes" data-choosing={choose || undefined}>
      <section className="changes-files" aria-label="Changed files">
        {!choose && (
          <Segmented<Group>
            label="Group the files"
            options={
              chat.git || chat.repos.length > 0
                ? GROUPS
                : GROUPS.filter(([value]) => value !== "commit")
            }
            value={group}
            onChange={setGroup}
          />
        )}
        {only !== null && (
          <p className="changes-only">
            Only <strong>{only}</strong>
            <Button variant="link" onClick={() => openChange(chat.id, null, owner)}>
              Show all changes
            </Button>
          </p>
        )}
        {chat.owners.length > 1 && (choose || group !== "agent") && (
          <label className="changes-owner">
            Changes of{" "}
            <select value={owner} onChange={(event) => pick(null, event.target.value)}>
              {chat.owners.map((id) => (
                <option key={id} value={id}>
                  {nameOf(id)}
                </option>
              ))}
            </select>
          </label>
        )}
        {error !== null && changes !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {choosing.unread !== null && (
          <p className="error" role="alert">
            {choosing.unread}
          </p>
        )}
        {changes !== null && changes.unreadable.length > 0 && (
          <p className="error" role="alert">
            Git can&rsquo;t read {changes.unreadable.join(", ")}.
          </p>
        )}
        {changes !== null && (
          <>
            <Limits changes={changes} />
            <div className="changes-list">
              {choose && (
                <>
                  <CommitRows
                    of={choosing}
                    path={path}
                    onPick={(each) => pick(each, owner)}
                  />
                  {rest.map(([label, files]) => (
                    <section key={label} aria-label={label}>
                      <h3>{label}</h3>
                      {rows(label, files, owner, true)}
                    </section>
                  ))}
                </>
              )}
              {!choose && group === "file" &&
                folders.map(([folder, files]) => {
                  const label = written(folder, repos) || "Top folder";
                  return (
                    <section key={folder} aria-label={label}>
                      <h3>{label}</h3>
                      {rows(label, files, owner)}
                    </section>
                  );
                })}
              {!choose && group === "agent" &&
                byAgent(chat, every, listed).map(({ id, lists }) => (
                  <section key={id} aria-label={nameOf(id)}>
                    <h3>{nameOf(id)}</h3>
                    {lists === null ? (
                      <p className="placeholder">Reading its changes…</p>
                    ) : lists.length === 0 ? (
                      <p className="placeholder">No changes.</p>
                    ) : (
                      lists.map(({ place, files }) => (
                        <Fragment key={place}>{rows(nameOf(id), files, place)}</Fragment>
                      ))
                    )}
                  </section>
                ))}
              {!choose && group === "commit" &&
                (commits === null ? (
                  <p className="placeholder">The commits could not be read.</p>
                ) : (
                  byCommit(files, commits).map(({ commit, files }) => {
                    const subject =
                      commit === null ? "Not committed" : commit.subject || "(no message)";
                    const label = commit?.repo ? `${commit.repo} · ${subject}` : subject;
                    return (
                      <section key={commit?.sha ?? "none"} aria-label={label}>
                        <h3 className="changes-commit">
                          {label}
                          {commit && <code className="changes-sha">{commit.sha.slice(0, 7)}</code>}
                        </h3>
                        {rows(label, files, owner)}
                      </section>
                    );
                  })
                ))}
            </div>
            <footer>
              {choose ? (
                <CommitForm of={choosing} />
              ) : (
                <p className="changes-branch">
                  {/* Whether it is pushed is known of all the repositories together. */}
                  {only === null
                    ? branchLine(changes, commits)
                    : branchLine({ ...changes, files: [...files], total: files.length }, null)}
                </p>
              )}
              {inCopy && chat.repos.length === 0 && <Apply copy={copy} none={loose.length === 0} />}
              {inCopy && chat.repos.length > 0 && loose.length > 0 && (
                <FolderFiles paths={loose} copy={copy} />
              )}
            </footer>
          </>
        )}
      </section>
      <section className="changes-diff" aria-label="Diff">
        {send.error !== null && (
          <p className="error" role="alert">
            {send.error}
          </p>
        )}
        {copy.error !== null && (
          <p className="error" role="alert">
            {copy.error}
          </p>
        )}
        {copy.back !== null && (
          <p>
            <Button variant="link" disabled={copy.busy} onClick={copy.back.undo}>
              Put {copy.back.path} back
            </Button>
          </p>
        )}
        {changes === null &&
          (error === null || starting ? (
            <p className="pane-state">{error ?? "Reading the changes…"}</p>
          ) : (
            <p className="pane-state" role="alert" data-failed>
              {error}
            </p>
          ))}
        {changes !== null && file === null && (
          <p className="pane-state">
            {path === null ? (
              only !== null ? (
                `No changes in ${only}.`
              ) : (
                `No changes against ${chat.git ? changes.base : "the folder"}.`
              )
            ) : (
              <>
                <code>{path}</code> has no changes now.
              </>
            )}
          </p>
        )}
        {changes !== null && file !== null && (
          <>
            <header>
              <code className="path">{written(file.path, repos)}</code>
              {several && uncommitted === null && <Badge>{nameOf(of)}</Badge>}
              <Meta file={file} />
              <span className="changes-actions">
                <Menu
                  label="Diff view"
                  text={
                    <>
                      Split <span className="opens" aria-hidden>▾</span>
                    </>
                  }
                  items={[
                    ...VIEWS.map(
                      ([value, text]): MenuItem => [text, () => setView(value), value === view],
                    ),
                    // The design of the ticks has no button for it.
                    ...(uncommitted !== null && !copy.busy
                      ? [["Revert file", () => copy.undo(file.path, true)] satisfies MenuItem]
                      : []),
                  ]}
                />
                <Button
                  aria-expanded={asking !== null}
                  onClick={() => setAsking((last) => (last === null ? "" : null))}
                >
                  Ask for a change
                </Button>
                {uncommitted === null && (inCopy || inGit(file.path)) && (
                  <Button
                    disabled={copy.busy}
                    onClick={() => copy.undo(file.path, inGit(file.path))}
                  >
                    {inGit(file.path) ? "Revert file" : "Undo changes"}
                  </Button>
                )}
              </span>
            </header>
            {asking !== null && (
              <SendForm
                label={`What to change in ${file.path}`}
                about="on this file"
                to={send.to}
                draft={asking}
                busy={send.busy}
                onDraft={setAsking}
                onCancel={() => setAsking(null)}
                onSend={() =>
                  void send.send(askMessage(file.path, asking)).then((sent) => {
                    if (sent) setAsking(null);
                  })
                }
              />
            )}
            {uncommitted !== null ? (
              <Hunks
                key={`${owner}:${file.path}`}
                of={choosing}
                file={uncommitted}
                send={send}
                split={view === "split"}
              />
            ) : (
              <Diff
                key={`${owner}:${file.path}`}
                owner={owner}
                file={file}
                changes={changes}
                send={send}
                split={view === "split"}
              />
            )}
          </>
        )}
      </section>
    </div>
  );
}

/** Each agent's files, in the team's order: those of its own worktree, and those it owns in one
 *  it shares. An agent without any shows only when it has a worktree, and none of the files in
 *  it are another's; `lists` is null while its worktree is read. */
function byAgent(
  chat: OpenChat,
  every: ReadonlyMap<string, ChangeList | null>,
  listed: (files: readonly ChangedFile[]) => readonly ChangedFile[],
): { id: string; lists: { place: string; files: ChangedFile[] }[] | null }[] {
  const found = new Map<string, { place: string; files: ChangedFile[] }[] | null>();
  for (const place of chat.owners) {
    const list = every.get(place) ?? null;
    const files = listed(list?.files ?? []);
    if (list === null || files.length === 0) {
      if (!found.has(place)) found.set(place, list === null ? null : []);
      continue;
    }
    for (const file of files) {
      const id = agentOfFile(file.path, place, chat.team);
      const lists = found.get(id) ?? [];
      const own = lists.find((each) => each.place === place);
      if (own) own.files.push(file);
      else lists.push({ place, files: [file] });
      found.set(id, lists);
    }
  }
  const order = [...chat.team.map((each) => each.id), ...chat.owners];
  return [...found]
    .map(([id, lists]) => ({ id, lists }))
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

/** What the list leaves out, or is not counted against; nothing for a list that is whole. */
function Limits({ changes }: { changes: ChangeList }) {
  const { files, truncated } = changes;
  const gone = [changes, ...changes.repos].filter((each) => each.base_fallback);
  if (!truncated && gone.length === 0) return null;
  return (
    <p className="changes-limits">
      {truncated && `Only the first ${files.length} files are listed. `}
      {gone
        .map((each) => {
          const where = "name" in each ? ` of ${each.name}` : "";
          return `The branch ${each.requested_base}${where} is gone: compared with ${each.base}.`;
        })
        .join(" ")}
    </p>
  );
}

type View = "unified" | "split";

const VIEWS = [
  ["unified", "Unified"],
  ["split", "Split"],
] as const;

type Group = "file" | "agent" | "commit";

const GROUPS = [
  ["file", "By file"],
  ["agent", "By agent"],
  ["commit", "By commit"],
] as const;

interface Patch {
  file: DiffFile | null;
  binary: boolean;
  tooLarge: boolean;
  truncated: boolean;
}

function asPatch(raw: unknown): Patch {
  const read = (raw ?? {}) as Record<string, unknown>;
  return {
    file: typeof read.patch === "string" ? (splitDiff(read.patch)[0] ?? null) : null,
    binary: read.binary === true,
    tooLarge: read.too_large === true,
    truncated: read.truncated === true,
  };
}

/** One file's diff, read again each time the changes are. */
function Diff({
  owner,
  file,
  changes,
  send,
  split,
}: {
  owner: string;
  file: ChangedFile;
  changes: ChangeList;
  send: Send;
  split: boolean;
}) {
  const [patch, setPatch] = useState<Patch | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    const query = new URLSearchParams({ path: file.path });
    window.openfleet.agentd
      .call("GET", `/api/agents/${encodeURIComponent(owner)}/code/patch?${query}`)
      .then((raw) => {
        if (!current) return;
        setPatch(asPatch(raw));
        setError(null);
      })
      .catch((failure) => current && setError(problem(failure)));
    return () => {
      current = false;
    };
  }, [owner, file.path, changes]);

  if (error !== null) {
    return (
      <p className="pane-state" role="alert" data-failed>
        {error}
      </p>
    );
  }
  if (patch === null) return <p className="pane-state">Reading the diff…</p>;
  if (patch.binary) return <p className="pane-state">A binary file.</p>;
  if (patch.tooLarge) return <p className="pane-state">Too large to show.</p>;
  const lines = patch.file?.lines ?? [];
  return (
    <>
      {lines.length === 0 ? (
        <p className="pane-state">No changes to its lines.</p>
      ) : (
        <Lines label={`Changes to ${file.path}`} path={file.path} lines={lines} send={send} split={split} grows />
      )}
      {patch.truncated && <p className="placeholder">The diff is cut short here.</p>}
    </>
  );
}
