// Land (docs/design/46): where a chat's work goes, and how. The button is in the chat's header, in
// What happened, in the Pull request tab and in Source control. Its panel shows the chat's stack,
// whose base you can change, and the ways to land, each with what it will do: open pull requests,
// merge into the base, or push onto it. The service lands (core/land.py in services/agentd).

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Badge } from "../design/Badge";
import { Button, type ButtonVariant } from "../design/Button";
import { Icon, type IconName } from "../design/Icon";
import { Markdown } from "../design/Markdown";
import { Select } from "../design/Select";
import { useModal } from "../design/useModal";
import { useShowConflicts } from "../layout/reveal";
import { gitChanged } from "../source/changed";
import { shortBranch } from "../source/shortBranch";
import { chatPath, chatsChanged, problem } from "./api";
import { asOptions, oneBase, pullStep, toLand, waysOf, type LandOptions, type LandRepo, type Way } from "./land";
import { OpenPullDialog } from "./OpenPull";

const ICONS: Record<Way, IconName> = { pull: "source", merge: "land", push: "collapsed" };

/** The room kept round the panel, and between it and its button. */
const MARGIN = 24;
const GAP = 4;

export function LandButton({
  project,
  chatId,
  title,
  variant,
  text = "Land",
  onShowPull,
}: {
  project: string;
  chatId: string;
  /** The chat's, where several may be open at once. */
  title?: string;
  variant?: ButtonVariant;
  text?: string;
  /** Shows the chat's pull requests; none where they show already. */
  onShowPull?(): void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // Once all has landed the button may go: the keyboard's place is then the chat's menu.
  useLayoutEffect(() => {
    const own = button.current;
    return () => {
      if (own !== null && own === document.activeElement) {
        document.querySelector<HTMLElement>(".chat-header-end > .ui-menu > button")?.focus();
      }
    };
  }, []);
  function close() {
    setOpen(false);
    button.current?.focus();
  }
  return (
    <>
      <Button
        ref={button}
        variant={variant}
        aria-label={title === undefined ? undefined : `Land ${title}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        {variant === "primary" && <Icon name="land" size="sm" />}
        {text}
        <span className="land-caret" aria-hidden />
      </Button>
      {open && (
        <Land project={project} chatId={chatId} at={button.current} onClose={close} onShowPull={onShowPull} />
      )}
    </>
  );
}

/** The panel, then the dialog of a pull request where that is the way. */
export function Land({
  project,
  chatId,
  at,
  onClose,
  onShowPull,
}: {
  project: string;
  chatId: string;
  /** What it opens under. */
  at: HTMLElement | null;
  /** Gives the focus back too. */
  onClose(): void;
  onShowPull?(): void;
}) {
  const [drafting, setDrafting] = useState<LandOptions | null>(null);
  const showConflicts = useShowConflicts();
  return createPortal(
    drafting !== null ? (
      <OpenPullDialog
        path={`${chatPath(project, chatId)}/pull-request`}
        project={project}
        drafts={drafting}
        onClose={onClose}
      />
    ) : (
      <LandPanel
        path={chatPath(project, chatId)}
        at={at}
        onClose={onClose}
        onConflicts={() => {
          onClose();
          showConflicts({ chat: chatId });
        }}
        onShowPull={
          onShowPull &&
          (() => {
            onClose();
            onShowPull();
          })
        }
        onDraft={setDrafting}
      />
    ),
    document.body,
  );
}

function LandPanel({
  path,
  at,
  onClose,
  onConflicts,
  onShowPull,
  onDraft,
}: {
  path: string;
  /** Its button, which it opens under. */
  at: HTMLElement | null;
  onClose(): void;
  /** Shows the chat's Conflicts. */
  onConflicts(): void;
  onShowPull?(): void;
  onDraft(options: LandOptions): void;
}) {
  const [options, setOptions] = useState<LandOptions | null>(null);
  const [picked, setPicked] = useState<Way | null>(null);
  const [busy, setBusy] = useState<"base" | "land" | "conflicts" | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What landed left to do, such as a checkout to pull. */
  const [notes, setNotes] = useState<string[] | null>(null);

  // While it lands, the panel stays: closing it would lose the answer.
  const close = () => {
    if (busy !== "land" && busy !== "conflicts") onClose();
  };
  const modal = useModal(close);
  const panel = modal.ref;

  async function read(call: () => Promise<unknown>) {
    const found = asOptions(await call());
    if (found === null) throw new Error("The service is older than the app: restart it to land work.");
    setOptions(found);
  }

  useEffect(() => {
    let gone = false;
    window.openfleet.agentd.call("GET", `${path}/land`).then(
      (raw) => {
        if (gone) return;
        const found = asOptions(raw);
        if (found === null) setError("The service is older than the app: restart it to land work.");
        else setOptions(found);
      },
      (failure) => !gone && setError(problem(failure)),
    );
    return () => {
      gone = true;
    };
  }, [path]);

  // Under its button, inside the window; it grows once it is read.
  useLayoutEffect(() => {
    const box = panel.current;
    if (box === null) return;
    const place = () => {
      const from = at?.getBoundingClientRect() ?? new DOMRect();
      const left = Math.min(from.left, window.innerWidth - box.offsetWidth - MARGIN);
      const top = Math.min(from.bottom + GAP, window.innerHeight - box.offsetHeight - GAP);
      box.style.left = `${Math.max(GAP, left)}px`;
      box.style.top = `${Math.max(GAP, top)}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  });

  useEffect(() => {
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus();
  }, [options, busy, notes]);

  const repos = options === null ? [] : toLand(options.repos);
  const ways = waysOf(repos).map((each) =>
    each.way === "pull" && each.tag === null && onShowPull === undefined && pullStep(repos) === "show"
      ? { ...each, tag: "open already" }
      : each,
  );
  const first = options?.how === "merge" ? "merge" : "pull";
  const can = (way: Way) => ways.find((each) => each.way === way)?.tag === null;
  // The profile's way, else the first that is possible.
  const way = picked !== null && can(picked) ? picked : can(first) ? first : (ways.find(({ tag }) => tag === null)?.way ?? null);
  const chosen = ways.find((each) => each.way === way);
  const base = oneBase(repos);
  const names = repos.flatMap(({ name }) => name ?? []);
  const left = options?.repos.reduce((sum, repo) => sum + repo.uncommitted, 0) ?? 0;

  async function rebase(branch: string | null) {
    setBusy("base");
    setError(null);
    try {
      await read(() => window.openfleet.agentd.call("POST", `${path}/land-base`, { branch }));
      chatsChanged();
    } catch (failure) {
      setError(problem(failure));
    }
    setBusy(null);
  }

  const conflicting = repos.filter((repo) => (repo.conflicts ?? []).length > 0);
  const merging = repos.some((repo) => repo.merging);

  /** Merges the base into the chat's branch, where the two conflict, and shows what does. */
  async function resolve() {
    if (merging) return onConflicts();
    setBusy("conflicts");
    setError(null);
    try {
      const asked = conflicting.map(({ name, base, tip, head }) => ({ name, base, tip, head }));
      await window.openfleet.agentd.call("POST", `${path}/merge`, { repos: asked });
      gitChanged();
      chatsChanged();
      onConflicts();
    } catch (failure) {
      setError(problem(failure));
      setBusy(null);
    }
  }

  async function run() {
    if (options === null || way === null || busy !== null) return;
    const step = pullStep(repos);
    if (way === "pull" && step === "open") return onDraft(options);
    if (way === "pull" && step === "show") return onShowPull?.();
    setBusy("land");
    setError(null);
    try {
      if (way === "pull") {
        await window.openfleet.agentd.call("POST", `${path}/pull-request-ready`, {});
        chatsChanged();
        return onClose();
      }
      const asked = repos.map(({ name, base, tip, head }) => ({ name, base, tip, head }));
      const reply = (await window.openfleet.agentd.call("POST", `${path}/land`, { way, repos: asked })) as {
        landed?: { note: string | null }[];
      } | null;
      chatsChanged();
      const said = (reply?.landed ?? []).flatMap(({ note }) => note ?? []);
      if (said.length === 0) return onClose();
      setNotes(said);
    } catch (failure) {
      setError(problem(failure));
      // What it was refused for shows then, and what landed before it is gone from it.
      await read(() => window.openfleet.agentd.call("GET", `${path}/land`)).catch(() => {});
      chatsChanged();
    }
    setBusy(null);
  }

  return (
    <div className="land-over" onPointerDown={(event) => event.target === event.currentTarget && close()}>
      <div
        {...modal}
        className="land"
        role="dialog"
        aria-modal="true"
        aria-label="Land this chat's work"
        aria-busy={options === null ? error === null : busy !== null}
        // The chat's own keys are not the panel's.
        onKeyDown={(event) => {
          event.stopPropagation();
          modal.onKeyDown(event);
        }}
      >
        <header>
          <h2>Land this chat&rsquo;s work</h2>
          {names.length > 0 && <span>{names.length === 1 ? names[0] : `${names.length} repos`}</span>}
        </header>
        {notes !== null ? (
          <>
            <div className="land-said">
              <p>It landed.</p>
              {notes.map((note) => (
                <p key={note}>
                  <Markdown text={note} inline />
                </p>
              ))}
            </div>
            <footer>
              <Button variant="primary" onClick={onClose}>
                Close
              </Button>
            </footer>
          </>
        ) : options === null ? (
          <p className="land-said" role={error === null ? undefined : "alert"} data-error={error !== null}>
            {error === null ? "Asking the remote…" : <Markdown text={error} inline />}
          </p>
        ) : repos.length === 0 ? (
          <p className="land-said" role={error === null ? undefined : "alert"} data-error={error !== null}>
            {error !== null ? (
              <Markdown text={error} inline />
            ) : left > 0 ? (
              "Nothing is committed yet. Commit the files in the Changes tab, then land them."
            ) : (
              "There is nothing left to land."
            )}
          </p>
        ) : (
          <>
            <Stack
              options={options}
              branch={repos[0].branch}
              base={base}
              several={repos.length}
              bases={[...new Set(repos.flatMap((repo) => repo.branches))].toSorted()}
              disabled={busy !== null}
              onBase={(branch) => void rebase(branch)}
            />
            <div className="land-ways" role="radiogroup" aria-label="How to land it">
              {ways.map((each) => (
                <label key={each.way} className="land-way" data-picked={each.way === way} data-off={each.tag !== null}>
                  <input
                    type="radio"
                    name="land-way"
                    aria-label={each.title}
                    aria-describedby={`land-${each.way}`}
                    checked={each.way === way}
                    disabled={each.tag !== null || busy !== null}
                    onChange={() => setPicked(each.way)}
                  />
                  <span className="land-icon">
                    <Icon name={ICONS[each.way]} size="sm" />
                  </span>
                  <span className="land-text" id={`land-${each.way}`}>
                    <span className="land-title">
                      <strong>{each.title}</strong>
                      {each.way === first && <Badge>profile default</Badge>}
                      {each.tag !== null && <Badge tone="waiting">{each.tag}</Badge>}
                    </span>
                    <span>
                      <Markdown text={each.about} inline />
                      {each.way === first && each.tag === null && " Your profile’s default."}
                    </span>
                    {each.detail !== "" && <code>{each.detail}</code>}
                  </span>
                </label>
              ))}
            </div>
            {(merging || conflicting.length > 0) && (
              <div className="land-conflicts">
                <Icon name="warning" size="sm" />
                <p>{merging ? "A merge is not finished in the chat’s worktree." : conflictsIn(conflicting)}</p>
                <Button disabled={busy !== null} onClick={() => void resolve()}>
                  {busy === "conflicts" ? "Merging…" : merging ? "Show the conflicts" : "Resolve the conflicts"}
                </Button>
              </div>
            )}
            {error !== null && (
              <p className="land-said" role="alert" data-error>
                <Markdown text={error} inline />
              </p>
            )}
            <footer>
              <p>
                {way !== null && names.length > 1 && way !== "pull"
                  ? `${new Intl.ListFormat("en").format(names)} ${names.length === 2 ? "both" : "all"} ${way}, in one go.`
                  : ""}
                {left > 0 && ` ${left} ${left === 1 ? "file isn’t" : "files aren’t"} committed and stay${left === 1 ? "s" : ""} out.`}
              </p>
              <Button onClick={close} disabled={busy === "land"}>
                Cancel
              </Button>
              <Button variant="primary" disabled={way === null || busy !== null} onClick={() => void run()}>
                {busy === "land" ? "Landing…" : (chosen?.act ?? "Land")}
              </Button>
            </footer>
            <p className="land-foot">
              Stack onto another chat instead: pick its branch as the base. The deny list and protected
              branches still apply.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function conflictsIn(repos: readonly LandRepo[]): string {
  const files = repos.reduce((sum, repo) => sum + (repo.conflicts ?? []).length, 0);
  const where = repos.length > 1 ? ` in ${repos.length} repos` : "";
  return `${oneBase(repos) ?? "Each base"} changed the same lines: ${files} ${files === 1 ? "file conflicts" : "files conflict"}${where}.`;
}

/** This branch, its base, which you can change, and what that one is on. */
function Stack({
  options,
  branch,
  base,
  several,
  bases,
  disabled,
  onBase,
}: {
  options: LandOptions;
  branch: string;
  /** Null when it isn't the same everywhere. */
  base: string | null;
  /** How many repositories land. */
  several: number;
  bases: readonly string[];
  disabled: boolean;
  onBase(branch: string | null): void;
}) {
  const { stack, chats, chosen } = options;
  const under = base === null ? [] : stack.slice(1);
  const known = [...bases, ...chats.map((chat) => chat.branch)];
  return (
    <div className="land-stack">
      <span>Stack:</span>
      <code title={branch}>{shortBranch(branch)}</code>
      <Icon name="collapsed" size="sm" />
      <Select
        aria-label="Base branch"
        value={base ?? ""}
        disabled={disabled}
        onChange={({ target }) => onBase(target.value === "" ? null : target.value)}
      >
        {(base === null || chosen !== null) && (
          <option value="">{base === null ? "each repo’s own" : "The chat’s own base"}</option>
        )}
        {base !== null && !known.includes(base) && <option value={base}>{shortBranch(base)}</option>}
        {bases.map((each) => (
          <option key={each}>{each}</option>
        ))}
        {chats.length > 0 && (
          <optgroup label="Other chats">
            {chats.map((chat) => (
              <option key={chat.id} value={chat.branch} title={chat.title}>
                {shortBranch(chat.branch)}
              </option>
            ))}
          </optgroup>
        )}
      </Select>
      {under.map((each) => (
        <span key={each.branch} className="land-under" title={each.chat ?? undefined}>
          <Icon name="collapsed" size="sm" />
          <code>{shortBranch(each.branch)}</code>
        </span>
      ))}
      <span>
        {stack[0]?.chat != null && base === stack[0].branch
          ? `on “${stack[0].chat}”`
          : `base${several > 1 && base !== null ? `, in ${several === 2 ? "both" : `all ${several}`} repos` : ""}`}
      </span>
    </div>
  );
}
