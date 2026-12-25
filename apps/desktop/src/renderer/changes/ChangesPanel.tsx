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

import { Fragment, useCallback, useContext, useEffect, useRef, useState } from "react";

import { type DiffFile, splitDiff } from "../../main/diff";
import { chatPath, problem } from "../chats/api";
import { NoChat } from "../chats/NoChat";
import { useOpenChat, type OpenChat } from "../chats/open";
import { Avatar } from "../design/Avatar";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Counts } from "../design/Counts";
import { DiffTable } from "../design/DiffTable";
import { Icon } from "../design/Icon";
import { List, ListRow } from "../design/List";
import { Menu } from "../design/Menu";
import { Segmented } from "../design/Segmented";
import { agentOfFile, looks, members } from "../team/team";
import { askMessage, lineKey, lineMessage, lineNumber } from "./ask";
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
import { openChange, usePicked } from "./selection";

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
  const { changes, commits, error, refresh } = open;
  const picked = usePicked(chat.id).path;
  const folders = byFolder(changes?.files ?? []);
  const path = picked ?? folders[0]?.[1][0].path ?? null;
  const file = changes?.files.find((each) => each.path === path) ?? null;
  const copy = useCopy(chat, owner, refresh);
  // The copy is the lead's.
  const inCopy = !chat.git && owner === chat.id;
  const repos = changes?.repos ?? [];
  // Whether the file is in a repository's worktree: reverted there, not applied to the folder.
  const inGit = (each: string) => chat.git || repoOf(each, repos) !== null;
  const loose = changes?.files.filter((each) => !inGit(each.path)).length ?? 0;
  // Before its first turn has made it, there is no worktree to read.
  const starting =
    changes === null && chat.team.some((each) => ["running", "waiting", "new"].includes(each.status));
  const nameOf = (id: string) => chat.team.find((each) => each.id === id)?.name ?? id;
  const colours = looks(members(chat.id, chat.team, []), chat.id);
  const several = chat.team.length > 1;
  // Whom the picked file's messages go to.
  const of = path === null ? owner : agentOfFile(path, owner, chat.team);
  const send = useSend(of, nameOf(of));
  const [group, setGroup] = useState<Group>("file");
  const every = useEveryOwner(chat, owner, changes, group === "agent");
  /** `place`: the agent whose worktree they are in. */
  const rows = (label: string, files: readonly ChangedFile[], place: string) => (
    <List label={label}>
      {files.map((each) => {
        const by = agentOfFile(each.path, place, chat.team);
        return (
          <ListRow
            key={each.path}
            title={each.path.split("/").at(-1) ?? each.path}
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
            onClick={() => openChange(chat.id, each.path, place)}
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
    <div className="changes">
      <section className="changes-files" aria-label="Changed files">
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
        {chat.owners.length > 1 && group !== "agent" && (
          <label className="changes-owner">
            Changes of{" "}
            <select value={owner} onChange={(event) => openChange(chat.id, null, event.target.value)}>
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
        {changes !== null && changes.unreadable.length > 0 && (
          <p className="error" role="alert">
            Git can&rsquo;t read {changes.unreadable.join(", ")}.
          </p>
        )}
        {changes !== null && (
          <>
            <Limits changes={changes} />
            <div className="changes-list">
              {group === "file" &&
                folders.map(([folder, files]) => {
                  const label = written(folder, repos) || "Top folder";
                  return (
                    <section key={folder} aria-label={label}>
                      <h3>{label}</h3>
                      {rows(label, files, owner)}
                    </section>
                  );
                })}
              {group === "agent" &&
                byAgent(chat, every).map(({ id, lists }) => (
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
              {group === "commit" &&
                (commits === null ? (
                  <p className="placeholder">The commits could not be read.</p>
                ) : (
                  byCommit(changes.files, commits).map(({ commit, files }) => {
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
              <p className="changes-branch">{branchLine(changes, commits)}</p>
              {inCopy && (chat.repos.length === 0 || loose > 0) && (
                <Apply copy={copy} none={loose === 0} />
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
              `No changes against ${chat.git ? changes.base : "the folder"}.`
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
              {several && <Badge>{nameOf(of)}</Badge>}
              <Meta file={file} />
              <span className="changes-actions">
                <Menu
                  label="Diff view"
                  text={
                    <>
                      Split <span className="opens" aria-hidden>▾</span>
                    </>
                  }
                  items={VIEWS.map(([value, text]) => [text, () => setView(value), value === view])}
                />
                <Button
                  aria-expanded={asking !== null}
                  onClick={() => setAsking((last) => (last === null ? "" : null))}
                >
                  Ask for a change
                </Button>
                {(inCopy || inGit(file.path)) && (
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
            <Diff
              key={`${owner}:${file.path}`}
              owner={owner}
              file={file}
              changes={changes}
              send={send}
              split={view === "split"}
            />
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
): { id: string; lists: { place: string; files: ChangedFile[] }[] | null }[] {
  const found = new Map<string, { place: string; files: ChangedFile[] }[] | null>();
  for (const place of chat.owners) {
    const list = every.get(place) ?? null;
    if (list === null || list.files.length === 0) {
      if (!found.has(place)) found.set(place, list === null ? null : []);
      continue;
    }
    for (const file of list.files) {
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

const STATUS: Record<string, string> = { D: "deleted", T: "type changed" };

type Group = "file" | "agent" | "commit";

const GROUPS = [
  ["file", "By file"],
  ["agent", "By agent"],
  ["commit", "By commit"],
] as const;

function Meta({ file }: { file: ChangedFile }) {
  return (
    <>
      {file.submodule && <Badge>submodule</Badge>}
      {STATUS[file.status] && <Badge>{STATUS[file.status]}</Badge>}
      {file.binary ? (
        <Badge>binary</Badge>
      ) : file.too_large ? (
        <Badge>large</Badge>
      ) : (
        file.added !== null &&
        file.removed !== null && <Counts added={file.added} removed={file.removed} />
      )}
    </>
  );
}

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
  // The line being commented on, by its key, and the comment.
  const [note, setNote] = useState<{ key: string; draft: string } | null>(null);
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
        <DiffTable
          label={`Changes to ${file.path}`}
          lines={lines}
          split={split}
          onPick={(line) =>
            setNote((last) =>
              last?.key === lineKey(line) ? null : { key: lineKey(line), draft: "" },
            )
          }
          under={(line, index) =>
            note?.key === lineKey(line) && (
              <SendForm
                label={`Your comment on line ${lineNumber(line)}`}
                about={`on line ${lineNumber(line)}`}
                to={send.to}
                draft={note.draft}
                busy={send.busy}
                onDraft={(draft) => setNote({ ...note, draft })}
                onCancel={() => setNote(null)}
                onSend={() =>
                  void send.send(lineMessage(file.path, lines, index, note.draft)).then((sent) => {
                    if (sent) setNote(null);
                  })
                }
              />
            )
          }
        />
      )}
      {patch.truncated && <p className="placeholder">The diff is cut short here.</p>}
    </>
  );
}

interface Send {
  /** The name of the agent it goes to. */
  to: string;
  busy: boolean;
  /** Why the last message was not sent. */
  error: string | null;
  /** Whether it was sent. */
  send(message: string): Promise<boolean>;
  /** Clear `error`. */
  forget(): void;
}

/** Messages to the agent the file is of. */
function useSend(owner: string, to: string): Send {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = useRef(false);
  async function send(message: string) {
    if (working.current) return false;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      const path = `/api/agents/${encodeURIComponent(owner)}/messages`;
      await window.openfleet.agentd.call("POST", path, { message });
      return true;
    } catch (failure) {
      setError(problem(failure));
      return false;
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  const forget = useCallback(() => setError(null), []);
  return { to, busy, error, send, forget };
}

/** A message to write and send: a change asked of a file, or a comment on a line. */
function SendForm({
  label,
  about,
  to,
  draft,
  busy,
  onDraft,
  onSend,
  onCancel,
}: {
  label: string;
  /** What it is on, after "You": "on line 49". */
  about: string;
  to: string;
  draft: string;
  busy: boolean;
  onDraft(draft: string): void;
  onSend(): void;
  onCancel(): void;
}) {
  return (
    <form
      className="changes-ask"
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      <span className="changes-about">You · {about}</span>
      <textarea
        aria-label={label}
        rows={1}
        value={draft}
        disabled={busy}
        autoFocus
        onChange={(event) => onDraft(event.target.value)}
      />
      <span className="changes-send">
        <Button type="submit" variant="primary" disabled={busy || draft.trim() === ""}>
          Send to {to}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </span>
    </form>
  );
}

interface Copy {
  busy: boolean;
  /** Why the last action failed, or what it left out. */
  error: string | null;
  /** The file just undone, and what puts its changes back. */
  back: { path: string; undo(): void } | null;
  /** What an apply would overwrite, to be confirmed. */
  asking: string | null;
  /** `inGit`: it is in a repository's worktree. */
  undo(path: string, inGit: boolean): void;
  apply(confirm: boolean): void;
  cancel(): void;
}

/** What you can do with the changes: revert a file of a repository's worktree, or, in a folder
 *  without Git, undo a file of the chat's copy and apply the changes to the folder. */
function useCopy(chat: OpenChat, owner: string, refresh: () => Promise<void>): Copy {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [back, setBack] = useState<Copy["back"]>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const working = useRef(false);

  async function act(
    action: "revert" | "undo" | "apply",
    body: object,
    done: (reply: Reply) => void,
  ) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    setAsking(null);
    try {
      const path =
        action === "revert"
          ? `/api/agents/${encodeURIComponent(owner)}/code/revert`
          : `${chatPath(chat.project, chat.id)}/${action}`;
      done(((await window.openfleet.agentd.call("POST", path, body)) ?? {}) as Reply);
      await refresh();
    } catch (failure) {
      setError(problem(failure));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  const undo = (path: string, inGit: boolean, to?: string) =>
    void act(inGit ? "revert" : "undo", { path, ...(to !== undefined && { to }) }, ({ snapshot }) => {
      const undone = to === undefined && snapshot !== undefined;
      setBack(undone ? { path, undo: () => undo(path, inGit, snapshot) } : null);
    });

  return {
    busy,
    error,
    back,
    asking,
    undo: (path, inGit) => undo(path, inGit),
    apply: (confirm) =>
      void act("apply", { confirm }, ({ confirm: question, too_large = [] }) => {
        if (question !== undefined) return setAsking(question);
        setBack(null);
        if (too_large.length > 0) setError(`Too large to apply: ${too_large.join(", ")}.`);
      }),
    cancel: () => setAsking(null),
  };
}

interface Reply {
  snapshot?: string;
  confirm?: string;
  too_large?: string[];
}

function Apply({ copy, none }: { copy: Copy; none: boolean }) {
  return (
    <div className="changes-apply">
      {copy.asking === null ? (
        <Button variant="primary" disabled={copy.busy || none} onClick={() => copy.apply(false)}>
          Apply to folder
        </Button>
      ) : (
        <div role="alert">
          <p>{copy.asking}</p>
          <Button disabled={copy.busy} onClick={() => copy.apply(true)}>
            Overwrite
          </Button>{" "}
          <Button variant="ghost" onClick={copy.cancel}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}
