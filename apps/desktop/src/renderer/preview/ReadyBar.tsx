// Ready to test (docs/design/32, #678): over the Preview, and over the conversation, while the
// chat's change waits for you to try it. It says where the change runs and takes what you think of
// it: something is off, to the composer, or it looks good, which is your OK. Its Preview starts by
// itself when the profile says so (src/main/readyPreviews.ts).

import { useEffect, useState } from "react";

import { chatPath, chatsChanged, problem } from "../chats/api";
import type { ListedChat } from "../chats/list";
import { Button } from "../design/Button";
import type { TabId } from "../layout/model";
import { useRunCommands } from "../runs/runs";
import type { LiveState, ReadyView } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { runsOf, selectTerminal } from "../terminal/selection";
import { shortBranch } from "../source/shortBranch";

/** The chat's change that waits for you to try it; null: there is none. */
export const readyOf = (state: LiveState | null, chatId: string): ReadyView | null =>
  state?.ready?.find((each) => each.chat === chatId) ?? null;

export function ReadyBar({
  ready,
  state,
  row,
  project,
  inChat = false,
  onAsk,
  onShow,
}: {
  ready: ReadyView;
  state: LiveState | null;
  /** The chat as its list has it: its branches. */
  row: ListedChat | undefined;
  project: string;
  /** Over the conversation: the next step is to try the change, in the Preview. */
  inChat?: boolean;
  /** Something is off: to the composer. */
  onAsk(): void;
  onShow(tab: TabId): void;
}) {
  const { starts } = useLiveState();
  const { runs } = useRunCommands(project, starts);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const servers = (state?.servers ?? []).filter((server) => server.chat === ready.chat);
  // In the commands' own order, whatever ports they got.
  const order = (runs?.commands ?? []).map(({ name }) => name);
  const ofRuns = servers
    .filter((server) => server.run)
    .sort((a, b) => order.indexOf(a.run ?? "") - order.indexOf(b.run ?? ""));
  const branches = [
    ...new Set([row?.branch, ...(row?.repos ?? []).map((repo) => repo.branch)].filter((name) => !!name)),
  ] as string[];
  const about = [
    ...(ofRuns.length > 0 ? ofRuns : servers).map(({ run, port }) =>
      run ? `${run} :${port}` : `:${port}`,
    ),
    ...branches.map(shortBranch),
  ];
  const confirmed = runs?.confirmed === true;
  const unconfirmed = runs !== null && !confirmed && runs.commands.length > 0;

  // Nothing runs before you confirm the commands: over the conversation, that is the next step.
  const toConfirm = unconfirmed && servers.length === 0;

  // Once per change; the main process knows which it started already.
  const starting = ready.preview && confirmed;
  useEffect(() => {
    if (!starting) return;
    let current = true;
    setError(null);
    window.openfleet.preview
      .start(ready.chat)
      .catch((failure) => current && setError(problem(failure)));
    return () => {
      current = false;
    };
  }, [starting, ready.chat, ready.round, ready.since]);

  async function good() {
    setBusy(true);
    setError(null);
    try {
      const path = `${chatPath(project, ready.chat)}/looks-good`;
      await window.openfleet.agentd.call("POST", path, { round: ready.round });
      chatsChanged();
      // What is left is yours: to commit, then to open the pull request.
      if (ready.commits === "you") onShow("changes");
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="ready-bar" aria-label="Ready to test">
      <div className="ready-line">
        <strong>Ready to test</strong>
        <span className="about" title={branches.join(", ") || undefined}>{about.join(" · ")}</span>
        {toConfirm && (
          <Button
            variant={inChat ? "primary" : "secondary"}
            onClick={() => {
              selectTerminal(runsOf(ready.chat));
              onShow("terminal");
            }}
          >
            Run commands
          </Button>
        )}
        <Button onClick={onAsk}>Something is off</Button>
        <Button
          variant={inChat ? "secondary" : "primary"}
          disabled={busy}
          onClick={() => void good()}
        >
          Looks good
        </Button>
        {inChat && !toConfirm && (
          <Button variant="primary" onClick={() => onShow("preview")}>
            Test it
          </Button>
        )}
      </div>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
