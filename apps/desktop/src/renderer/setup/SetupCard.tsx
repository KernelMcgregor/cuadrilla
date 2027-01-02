// Setting up a chat's own copy of your repos, in its conversation (docs/design/69): a line per
// repository and, when one failed, its last lines and what you can do about it.

import { useState } from "react";

import { problem } from "../chats/api";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Icon, type IconName } from "../design/Icon";
import { took, type Setup } from "./setup";

const ICONS: Record<string, IconName> = { ready: "check", failed: "close", skipped: "remove" };
const SAID: Record<string, string> = {
  failed: " failed",
  skipped: " skipped",
  stopped: " was stopped, and starts over with the next turn",
  again: " runs again with the next turn",
};

export function SetupCard({
  setups,
  ownEnv,
  path,
  started,
  onAnswer,
}: {
  setups: readonly Setup[];
  /** The repositories that have an env file of their own here. */
  ownEnv?: ReadonlySet<string>;
  /** The chat's setup in the service. */
  path: string;
  /** A worker of the chat has worked already, before this failed. */
  started: boolean;
  onAnswer(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** All that each repository that failed printed; null: not asked for. */
  const [output, setOutput] = useState<ReadonlyMap<string, string> | null>(null);
  const failed = setups.filter((each) => each.state === "failed");
  const ready = setups.filter((each) => each.state === "ready").length;
  const settled = ready === setups.length;

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }
  const answer = (text: "retry" | "skip") =>
    run(async () => {
      await window.openfleet.agentd.call("POST", path, { answer: text });
      setOutput(null);
      onAnswer();
    });
  const readAll = () =>
    run(async () => {
      const read = await Promise.all(
        failed.map(async ({ repo }) => {
          const asked = `${path}/output?repo=${encodeURIComponent(repo)}`;
          const read = (await window.openfleet.agentd.call("GET", asked)) as { text: string; cut: boolean };
          return [repo, read.cut ? `…\n${read.text}` : read.text] as const;
        }),
      );
      setOutput(new Map(read));
    });

  return (
    <section className="setup-card" aria-label="Setting up this chat’s copy">
      <header>
        <Icon name="prompt" size="sm" />
        <strong>Setting up this chat’s copy</strong>
        <Badge tone={settled ? "passed" : failed.length > 0 ? "waiting" : undefined}>
          {ready} of {setups.length} ready
        </Badge>
      </header>
      <ul>
        {setups.map((each) => (
          <li key={each.repo} data-state={each.state}>
            {ICONS[each.state] ? <Icon name={ICONS[each.state]} size="sm" /> : <i aria-hidden="true" />}
            <strong>{each.name}</strong>
            <span>
              <code>{each.command}</code>
              {SAID[each.state]}
              {ownEnv?.has(each.repo) && " · its own env file"}
            </span>
            <span className="took">{each.state === "skipped" ? "" : took(each.seconds)}</span>
            {each.state === "failed" && (
              <pre className="output" tabIndex={0} aria-label={`Output of ${each.name}`}>
                {(output?.get(each.repo) ?? each.tail) || (each.why ?? "It printed nothing.")}
              </pre>
            )}
          </li>
        ))}
      </ul>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {failed.length > 0 && (
        <footer>
          <span>{started ? "The lead knows." : "The lead knows, and hasn’t started any worker."}</span>
          <Button disabled={busy} onClick={() => (output === null ? void readAll() : setOutput(null))}>
            {output === null ? "See all output" : "See less"}
          </Button>
          <Button disabled={busy} onClick={() => void answer("skip")}>
            Skip it
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void answer("retry")}>
            Try again
          </Button>
        </footer>
      )}
    </section>
  );
}
