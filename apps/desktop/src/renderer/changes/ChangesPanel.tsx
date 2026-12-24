// The open chat's Changes tab (ADR 0015): the files its branch changes against the base branch,
// by folder, by the agent whose worktree they are in, or by the commits that changed them, and
// the diff of the one picked. A change can be asked of the file, or a line of its diff commented
// on, in a message to the agent whose worktree it is in (ask.ts). In a repository a file can be
// reverted to its base (`code/revert`, core/code_view.py in services/agentd). In a folder
// without Git, what the chat changed in its copy, where one file can be undone and the changes
// applied to the folder (core/folders.py).

import { useCallback, useContext, useEffect, useRef, useState } from "react";

import { type DiffFile, splitDiff } from "../../main/diff";
import { chatPath, problem } from "../chats/api";
import { useOpenChat, type OpenChat } from "../chats/open";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Counts } from "../design/Counts";
import { DiffTable } from "../design/DiffTable";
import { List, ListRow } from "../design/List";
import { Segmented } from "../design/Segmented";
import { askMessage, lineKey, lineMessage, lineNumber } from "./ask";
import {
  branchLine,
  byCommit,
  byFolder,
  ChangesContext,
  totals,
  type ChangedFile,
  type ChangeList,
  type OpenChanges,
  useEveryOwner,
} from "./changes";
import { openChange, usePicked } from "./selection";

export function ChangesPanel() {
  const chat = useOpenChat();
  const open = useContext(ChangesContext);
  if (chat === null || open === null) {
    return <p className="placeholder">Open a chat to see its changes.</p>;
  }
  if (open.owner === null) {
    return (
      <p className="placeholder">No changes: the chat gets its own branch once it changes code.</p>
    );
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
  // Before its first turn has made it, there is no worktree to read.
  const starting =
    changes === null && chat.team.some((each) => ["running", "waiting", "new"].includes(each.status));
  const nameOf = (id: string) => chat.team.find((each) => each.id === id)?.name ?? id;
  const send = useSend(owner, nameOf(owner));
  const [group, setGroup] = useState<Group>("file");
  const every = useEveryOwner(chat, owner, changes, group === "agent");
  // Who changed a file, beside it, once the chat has more than one agent.
  const badge = (id: string) => (chat.team.length > 1 ? nameOf(id) : null);
  const rows = (label: string, files: readonly ChangedFile[], agent: string) => (
    <List label={label}>
      {files.map((each) => (
        <ListRow
          key={each.path}
          title={each.path.split("/").at(-1) ?? each.path}
          selected={agent === owner && each.path === path}
          meta={<Meta file={each} agent={badge(agent)} />}
          onClick={() => openChange(chat.id, each.path, agent)}
        />
      ))}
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
          options={chat.git ? GROUPS : GROUPS.filter(([value]) => value !== "commit")}
          value={group}
          onChange={setGroup}
        />
        {chat.owners.length > 1 && group !== "agent" && (
          <label>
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
        {error !== null && (
          <p className={starting ? "placeholder" : "error"} role={starting ? undefined : "alert"}>
            {error}
          </p>
        )}
        {changes === null ? (
          error === null && <p className="placeholder">Reading the changes…</p>
        ) : (
          <>
            <Summary changes={changes} git={chat.git} />
            {inCopy && <Apply copy={copy} none={changes.files.length === 0} />}
            {group === "file" &&
              folders.map(([folder, files]) => (
                <section key={folder} aria-label={folder || "Top folder"}>
                  {folder !== "" && <h3>{folder}</h3>}
                  {rows(folder || "Top folder", files, owner)}
                </section>
              ))}
            {group === "agent" &&
              chat.owners.map((id) => {
                const list = every.get(id) ?? null;
                return (
                  <section key={id} aria-label={nameOf(id)}>
                    <h3>{nameOf(id)}</h3>
                    {list === null ? (
                      <p className="placeholder">Reading its changes…</p>
                    ) : list.files.length === 0 ? (
                      <p className="placeholder">No changes.</p>
                    ) : (
                      rows(nameOf(id), list.files, id)
                    )}
                  </section>
                );
              })}
            {group === "commit" &&
              (commits === null ? (
                <p className="placeholder">No commits to show.</p>
              ) : (
                byCommit(changes.files, commits).map(({ commit, files }) => {
                  const label = commit === null ? "Not committed" : commit.subject || "(no message)";
                  return (
                    <section key={commit?.sha ?? "none"} aria-label={label}>
                      <h3>
                        {label}
                        {commit && <code className="changes-sha">{commit.sha.slice(0, 7)}</code>}
                      </h3>
                      {rows(label, files, owner)}
                    </section>
                  );
                })
              ))}
            {chat.git && <p className="changes-branch">{branchLine(changes, commits)}</p>}
          </>
        )}
      </section>
      <section className="changes-diff" aria-label="Diff">
        {send.said !== null && (
          <p className={send.said.error ? "error" : "notice"} role="status">
            {send.said.text}
          </p>
        )}
        {copy.said !== null && (
          <p className={copy.said.error ? "error" : "notice"} role="status">
            {copy.said.text}{" "}
            {copy.said.back && (
              <Button variant="link" disabled={copy.busy} onClick={copy.said.back}>
                Put it back
              </Button>
            )}
          </p>
        )}
        {changes !== null && path !== null && file === null && (
          <p className="placeholder">
            <code>{path}</code> has no changes now.
          </p>
        )}
        {changes !== null && file !== null && (
          <>
            <header>
              <code className="path">{file.path}</code>
              <Meta file={file} />
              <span className="changes-actions">
                <Segmented<View>
                  label="Diff view"
                  options={VIEWS}
                  value={view}
                  onChange={setView}
                />
                <Button
                  aria-expanded={asking !== null}
                  onClick={() => setAsking((last) => (last === null ? "" : null))}
                >
                  Ask for a change
                </Button>
                {(inCopy || chat.git) && (
                  <Button disabled={copy.busy} onClick={() => copy.undo(file.path)}>
                    {chat.git ? "Revert file" : "Undo changes"}
                  </Button>
                )}
              </span>
            </header>
            {asking !== null && (
              <SendForm
                label={`What to change in ${file.path}`}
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

function Summary({ changes, git }: { changes: ChangeList; git: boolean }) {
  const { files, total, truncated } = changes;
  const all = totals(changes);
  const base = git ? <code>{changes.base}</code> : "the folder";
  if (all === null) return <p className="changes-summary">No changes against {base}.</p>;
  return (
    <p className="changes-summary">
      {truncated && total === null ? "Over " : ""}
      {total ?? files.length} {total === 1 ? "file" : "files"} changed against {base}{" "}
      <Counts {...all} />
      {truncated && ` The first ${files.length} are listed and counted.`}
      {changes.base_fallback && ` Its own base, ${changes.requested_base}, is gone.`}
    </p>
  );
}

type View = "unified" | "split";

const VIEWS = [
  ["unified", "Unified"],
  ["split", "Split"],
] as const;

const STATUS: Record<string, string> = { A: "added", D: "deleted", T: "type changed" };

type Group = "file" | "agent" | "commit";

const GROUPS = [
  ["file", "By file"],
  ["agent", "By agent"],
  ["commit", "By commit"],
] as const;

function Meta({ file, agent = null }: { file: ChangedFile; agent?: string | null }) {
  return (
    <>
      {agent !== null && <Badge tone="accent">{agent}</Badge>}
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
      <p className="error" role="alert">
        {error}
      </p>
    );
  }
  if (patch === null) return <p className="placeholder">Reading the diff…</p>;
  if (patch.binary) return <p className="placeholder">A binary file.</p>;
  if (patch.tooLarge) return <p className="placeholder">Too large to show.</p>;
  const lines = patch.file?.lines ?? [];
  return (
    <>
      {file.submodule && (
        <p className="notice">A submodule: the chat moves it to another commit.</p>
      )}
      {lines.length === 0 ? (
        <p className="placeholder">No changes to its lines.</p>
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
  /** Where the last message went, or why it did not. */
  said: { text: string; error: boolean } | null;
  /** Whether it was sent. */
  send(message: string): Promise<boolean>;
  /** Clear `said`. */
  forget(): void;
}

/** Messages to the agent whose worktree the changes are in. */
function useSend(owner: string, to: string): Send {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Send["said"]>(null);
  const working = useRef(false);
  async function send(message: string) {
    if (working.current) return false;
    working.current = true;
    setBusy(true);
    setSaid(null);
    try {
      const path = `/api/agents/${encodeURIComponent(owner)}/messages`;
      await window.openfleet.agentd.call("POST", path, { message });
      setSaid({ text: `Sent to ${to}.`, error: false });
      return true;
    } catch (failure) {
      setSaid({ text: problem(failure), error: true });
      return false;
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  const forget = useCallback(() => setSaid(null), []);
  return { to, busy, said, send, forget };
}

/** A message to write and send: a change asked of a file, or a comment on a line. */
function SendForm({
  label,
  to,
  draft,
  busy,
  onDraft,
  onSend,
  onCancel,
}: {
  label: string;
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
      <textarea
        aria-label={label}
        rows={3}
        value={draft}
        disabled={busy}
        autoFocus
        onChange={(event) => onDraft(event.target.value)}
      />
      <span>
        <Button type="submit" variant="primary" disabled={busy || draft.trim() === ""}>
          Send to {to}
        </Button>{" "}
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </span>
    </form>
  );
}

interface Copy {
  busy: boolean;
  /** What the last action did, or why it failed; `back` undoes an undo. */
  said: { text: string; error: boolean; back?: () => void } | null;
  /** What an apply would overwrite, to be confirmed. */
  asking: string | null;
  undo(path: string): void;
  apply(confirm: boolean): void;
  cancel(): void;
}

/** What you can do with the changes: revert a file of a repository's worktree, or, in a folder
 *  without Git, undo a file of the chat's copy and apply the changes to the folder. */
function useCopy(chat: OpenChat, owner: string, refresh: () => Promise<void>): Copy {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Copy["said"]>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const working = useRef(false);

  async function act(action: "undo" | "apply", body: object, done: (reply: Reply) => void) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setSaid(null);
    setAsking(null);
    try {
      const path =
        chat.git && action === "undo"
          ? `/api/agents/${encodeURIComponent(owner)}/code/revert`
          : `${chatPath(chat.project, chat.id)}/${action}`;
      done(((await window.openfleet.agentd.call("POST", path, body)) ?? {}) as Reply);
      await refresh();
    } catch (failure) {
      setSaid({ text: problem(failure), error: true });
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  const undo = (path: string, to?: string) =>
    void act("undo", { path, ...(to !== undefined && { to }) }, ({ snapshot }) =>
      setSaid(
        to === undefined
          ? {
              text: chat.git ? `Reverted ${path}.` : `Undid the changes to ${path}.`,
              error: false,
              ...(snapshot !== undefined && { back: () => undo(path, snapshot) }),
            }
          : { text: `Put the changes to ${path} back.`, error: false },
      ),
    );

  return {
    busy,
    said,
    asking,
    undo: (path) => undo(path),
    apply: (confirm) =>
      void act("apply", { confirm }, ({ confirm: question, applied = [], too_large = [] }) => {
        if (question !== undefined) return setAsking(question);
        const count = `${applied.length} ${applied.length === 1 ? "file" : "files"}`;
        const large = too_large.length > 0 ? ` Too large to apply: ${too_large.join(", ")}.` : "";
        setSaid({ text: `Applied ${count} to ${chat.project}.${large}`, error: false });
      }),
    cancel: () => setAsking(null),
  };
}

interface Reply {
  snapshot?: string;
  confirm?: string;
  applied?: string[];
  too_large?: string[];
}

function Apply({ copy, none }: { copy: Copy; none: boolean }) {
  return (
    <div className="changes-apply">
      <p>The chat works on a copy. Your folder changes when you apply this.</p>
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
