// The Chat tab's composer: a message to the chat's lead, sent now (a turn of its own, after any that
// runs) or, from the + menu, queued for its next turn (agentd's inbox, which starts no turn), with
// attachments: a file of its worktree, the text selected in its terminal, a hunk of its changes,
// or an element the Preview panel selected for it. Or dictated (dictation/Dictation.tsx).

import {
  useEffect,
  useId,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { Dictation } from "../dictation/Dictation";
import { useDictated } from "../dictation/useDictated";
import { Button, IconButton } from "../design/Button";
import { Icon } from "../design/Icon";
import { Menu, type MenuItem } from "../design/Menu";
import { useDraft } from "../layout/drafts";
import { terminalSelection } from "../terminal/selection";
import { hunks, label, withAttachments, type Attachment, type Hunk } from "./attachments";
import { onOffered, takeOffered } from "./offered";

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

type Picking = { kind: "none" } | { kind: "file" } | { kind: "hunk" };

export function Composer({
  agentId,
  agentName,
  placeholder = `Message ${agentName}…`,
  takesFor = [agentId],
  box,
  runsOn,
  onSent,
}: {
  agentId: string;
  agentName: string;
  placeholder?: string;
  /** Whose offered attachments it takes: the agent's, or every agent of its chat. */
  takesFor?: readonly string[];
  /** The text box, for who wants to focus it. */
  box?: RefObject<HTMLTextAreaElement | null>;
  /** What the agent runs on, beside Send. */
  runsOn?: ReactNode;
  onSent(): void;
}) {
  const [text, setText] = useDraft(`message:${agentId}`, "");
  const [attachments, setAttachments] = useDraft<Attachment[]>(`attached:${agentId}`, []);
  const [picking, setPicking] = useState<Picking>({ kind: "none" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dictated = useDictated(box);
  const { dictating } = dictated;
  const empty = text.trim() === "" && attachments.length === 0;
  const codePath = (what: string) => `/api/agents/${encodeURIComponent(agentId)}/code/${what}`;

  // What another panel offered these agents (an element of the preview): now, and as it comes.
  const takers = takesFor.join(" ");
  useEffect(() => {
    const ids = takers.split(" ");
    const take = (id: string) => {
      const offered = takeOffered(id);
      if (offered.length > 0) setAttachments((now) => [...now, ...offered]);
    };
    ids.forEach(take);
    return onOffered((id) => {
      if (ids.includes(id)) take(id);
    });
  }, [takers]);

  async function send(route: "inbox" | "messages") {
    if (empty || busy || dictating) return;
    setBusy(true);
    setError(null);
    try {
      const path = `/api/agents/${encodeURIComponent(agentId)}/${route}`;
      await window.openfleet.agentd.call("POST", path, {
        message: withAttachments(text, attachments),
      });
      setText("");
      setAttachments([]);
      onSent();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // As in New chat: Enter sends, Shift+Enter is a new line.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send("messages");
    }
  }

  const attach = (attachment: Attachment) => {
    setAttachments((now) => [...now, attachment]);
    setPicking({ kind: "none" });
    setError(null);
  };

  /** The text selected in one of the agent's terminals: the first that has one. */
  async function attachSelection() {
    setError(null);
    try {
      const terminals = await window.openfleet.terminal.list();
      const selected = terminals
        .filter((terminal) => terminal.agentId === agentId)
        .map((terminal) => terminalSelection(terminal.id))
        .find((selection) => selection !== "");
      if (selected === undefined) throw new Error(`Select text in one of ${agentName}'s terminals first.`);
      attach({ kind: "terminal", text: selected });
    } catch (failure) {
      setError(message(failure));
    }
  }

  const items: MenuItem[] = [
    ["File…", () => setPicking({ kind: "file" })],
    ["Terminal selection", () => void attachSelection()],
    ["Change hunk…", () => setPicking({ kind: "hunk" })],
  ];
  if (!empty && !busy && !dictating) items.push(["Queue for its next turn", () => void send("inbox")]);

  return (
    <form
      className="composer"
      aria-label="Composer"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void send("messages");
      }}
    >
      <textarea
        aria-label={`Message to ${agentName}`}
        placeholder={placeholder}
        rows={1}
        ref={dictated.box}
        value={text}
        readOnly={dictated.writing}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {attachments.length > 0 && (
        <ul className="attachments" aria-label="Attachments">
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
      {picking.kind === "file" && (
        <FilePicker
          load={() => window.openfleet.agentd.call("GET", codePath("tree"))}
          onPick={(path) => attach({ kind: "file", path })}
          onCancel={() => setPicking({ kind: "none" })}
        />
      )}
      {picking.kind === "hunk" && (
        <HunkPicker
          loadChanges={() => window.openfleet.agentd.call("GET", codePath("changes"))}
          loadPatch={(path) =>
            window.openfleet.agentd.call("GET", codePath(`patch?${new URLSearchParams({ path })}`))
          }
          onPick={(path, hunk) => attach({ kind: "hunk", path, ...hunk })}
          onCancel={() => setPicking({ kind: "none" })}
        />
      )}
      <div className="composer-bar">
        <Menu label="Attach" icon="add" items={items} />
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <span className="composer-end">
          {runsOn}
          <Dictation key={agentId} value={text} onChange={setText} {...dictated.mic} />
          <Button
            className="send"
            variant="primary"
            type="submit"
            aria-label="Send now"
            // Not `disabled` while there is nothing to send: it would look out of use.
            aria-disabled={empty || busy || dictating}
          >
            <Icon name="send" size="sm" />
          </Button>
        </span>
      </div>
    </form>
  );
}

const files = (raw: unknown, key: "files"): unknown[] => {
  const list = (raw as Record<string, unknown> | null)?.[key];
  return Array.isArray(list) ? list : [];
};

/** A file of the worktree as git lists it (`/code/tree`), or of `where`, typed with
 *  suggestions. */
export function FilePicker({
  load,
  where = "its worktree",
  onPick,
  onCancel,
}: {
  /** `{files: [path, …]}`. */
  load(): Promise<unknown>;
  where?: string;
  onPick(path: string): void;
  onCancel(): void;
}) {
  const [paths, setPaths] = useState<string[] | null>(null);
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);
  const listId = useId();
  useEffect(() => {
    let current = true;
    load()
      .then((raw) => {
        if (current) setPaths(files(raw, "files").filter((each) => typeof each === "string"));
      })
      .catch((failure) => current && setError(message(failure)));
    return () => {
      current = false;
    };
  }, []); // read once, when it opens
  function pick() {
    const chosen = path.trim();
    if (paths !== null && !paths.includes(chosen)) {
      setError(`${chosen} is not a file of ${where}.`);
      return;
    }
    onPick(chosen);
  }
  return (
    <div className="picker" role="group" aria-label="Attach a file">
      <label>
        File
        <input
          role="combobox"
          list={listId}
          value={path}
          onChange={(event) => setPath(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              pick();
            }
          }}
        />
      </label>
      <datalist id={listId}>
        {paths?.map((each) => <option key={each} value={each} />)}
      </datalist>
      <button type="button" disabled={path.trim() === ""} onClick={pick}>
        Attach
      </button>
      <button type="button" onClick={onCancel}>
        Cancel
      </button>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** One hunk of a changed file's patch (`/code/changes`, then `/code/patch?path=`). */
function HunkPicker({
  loadChanges,
  loadPatch,
  onPick,
  onCancel,
}: {
  loadChanges(): Promise<unknown>;
  loadPatch(path: string): Promise<unknown>;
  onPick(path: string, hunk: Hunk): void;
  onCancel(): void;
}) {
  const [changed, setChanged] = useState<string[] | null>(null);
  const [path, setPath] = useState("");
  const [found, setFound] = useState<Hunk[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    loadChanges()
      .then((raw) => {
        if (!current) return;
        const paths = files(raw, "files").map((row) => (row as { path?: unknown })?.path);
        setChanged(paths.filter((each): each is string => typeof each === "string"));
      })
      .catch((failure) => current && setError(message(failure)));
    return () => {
      current = false;
    };
  }, []); // read once, when it opens
  function choose(next: string) {
    setPath(next);
    setFound(null);
    setError(null);
    if (next === "") return;
    loadPatch(next)
      .then((raw) => {
        const patch = (raw as { patch?: unknown } | null)?.patch;
        setFound(typeof patch === "string" ? hunks(patch) : []);
      })
      .catch((failure) => setError(message(failure)));
  }
  return (
    <div className="picker" role="group" aria-label="Attach a change">
      <label>
        Changed file
        <select value={path} onChange={(event) => choose(event.target.value)}>
          <option value="">{changed === null ? "Reading…" : `${changed.length} changed`}</option>
          {changed?.map((each) => (
            <option key={each} value={each}>
              {each}
            </option>
          ))}
        </select>
      </label>
      <button type="button" onClick={onCancel}>
        Cancel
      </button>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {found !== null &&
        (found.length === 0 ? (
          <p className="placeholder">No hunk to attach: binary, too large or empty.</p>
        ) : (
          <ul className="hunks">
            {found.map((hunk, index) => (
              <li key={index}>
                <pre>{hunk.text}</pre>
                <button type="button" aria-label={`Attach ${hunk.header}`} onClick={() => onPick(path, hunk)}>
                  Attach
                </button>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}
