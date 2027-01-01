// What you can do with a chat's changes besides committing them: revert or undo a file, and apply
// those of its copy of the folder (core/folders.py in services/agentd). The Changes tab and the
// Chat tab share it.

import { useRef, useState } from "react";

import { chatPath, problem } from "../chats/api";
import type { OpenChat } from "../chats/open";
import { Button } from "../design/Button";
import { useTerm } from "../design/Term";
import { folderLine } from "./changes";

export interface Copy {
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
export function useCopy(chat: Pick<OpenChat, "id" | "project">, owner: string, refresh: () => Promise<void>): Copy {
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

/** The button, or what an apply would overwrite. */
export function Apply({
  copy,
  none,
  text = "Apply to folder",
}: {
  copy: Copy;
  none: boolean;
  text?: string;
}) {
  const term = useTerm("apply to folder");
  return (
    <div className="changes-apply">
      {copy.asking === null ? (
        <>
          <Button
            {...term.props}
            variant="primary"
            disabled={copy.busy || none}
            onClick={() => copy.apply(false)}
          >
            {text}
          </Button>
          {term.tip}
        </>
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

/** In a folder of several repositories, the changed files that are in none: what they are, and the
 *  button that writes them to the folder. */
export function FolderFiles({ paths, copy }: { paths: readonly string[]; copy: Copy }) {
  return (
    <div className="folder-files" role="group" aria-label="Files outside any repo">
      <p title={paths.join("\n")}>{folderLine(paths)}</p>
      <Apply copy={copy} none={false} text="Apply" />
    </div>
  );
}

/** The same in the chat, with what went wrong. */
export function ChatFolderFiles({
  chat,
  paths,
  refresh,
}: {
  chat: Pick<OpenChat, "id" | "project">;
  paths: readonly string[];
  refresh: () => Promise<void>;
}) {
  const copy = useCopy(chat, chat.id, refresh);
  return (
    <li className="folder-files-line">
      <FolderFiles paths={paths} copy={copy} />
      {copy.error !== null && (
        <p className="error" role="alert">
          {copy.error}
        </p>
      )}
    </li>
  );
}
