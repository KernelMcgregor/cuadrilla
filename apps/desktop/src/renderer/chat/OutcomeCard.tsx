// What happened, at the top of a chat in review or done (outcome.ts): how the work ended, what
// changed, what was checked, what is still open, and the next step as a button.

import { useContext, type ReactNode } from "react";

import { useChatActions } from "../chats/actions";
import { LandButton } from "../chats/LandMenu";
import type { ListedChat } from "../chats/list";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Counts } from "../design/Counts";
import { Icon } from "../design/Icon";
import { Markdown } from "../design/Markdown";
import { Term } from "../design/Term";
import { askDiagram } from "../diagram/asked";
import { DELTA } from "../diagram/diagrams";
import type { TabId } from "../layout/model";
import { took } from "../workflows/runs";
import type { Who } from "./Lines";
import { checksSaid, drawnSaid, round, stillOpen, type Outcome, type OutcomeRepo } from "./outcome";
import { ShortenContext } from "./paths";
import type { Changed } from "./Progress";
import type { Page } from "./record";
import { longAgo } from "./words";

/** How the agents' work ended, where they said nothing. */
function ending(ended: string | undefined, agents: number): string {
  if (ended === "failed") return "The lead's last turn failed.";
  if (ended === "stopped") return "The lead was stopped.";
  return agents > 1 ? "The agents finished." : "The agent finished.";
}

/** The service's next step, or where it has none for a chat in review, what is left to you. */
function nextOf({ next, ended, repos }: Outcome, reviewing: boolean): string | null {
  if (next !== null || !reviewing) return next;
  if (ended === "failed" || ended === "stopped") return "ask";
  return repos.some((repo) => repo.uncommitted > 0) ? "commit" : null;
}

const files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

export function OutcomeCard({
  chat,
  project,
  outcome,
  page,
  agents,
  who,
  changed,
  onShow,
  onRepo,
  onAsk,
}: {
  chat: ListedChat;
  project: string;
  /** Undefined while it is read; null: an older agentd has none. */
  outcome: Outcome | null | undefined;
  page: Page;
  agents: number;
  who: Who;
  /** What the chat changed in a folder without Git; null while nothing, or not known. */
  changed: Changed | null;
  onShow(tab: TabId): void;
  /** Shows the changes of one repository; null: of the only one. */
  onRepo(name: string | null): void;
  /** You want something changed: to the composer. */
  onAsk(): void;
}) {
  const shorten = useContext(ShortenContext);
  const { act, failed, dialog } = useChatActions(project);
  const reviewing = chat.state === "in_review";
  const span = round(page.entries, page.more);
  const ago = longAgo(chat.last_activity);
  const meta = [
    agents > 1 && `${agents} agents`,
    span && took(...span),
    ago && `finished ${ago}`,
  ].filter(Boolean);
  const repos = outcome?.repos ?? [];
  // A draft is no news: Land says what there is to do with it.
  const pulls = repos.filter((repo) => repo.pull_request !== null && !repo.pull_request.draft);
  const landed = repos.filter((repo) => repo.landed);
  const left = repos.reduce((sum, repo) => sum + repo.uncommitted, 0);
  const open = stillOpen(page.entries);
  // Of the chat as it is now: once you mark it done, the last read says what was next before.
  const next = outcome?.state === chat.state ? nextOf(outcome, reviewing) : null;
  const done = () => void act(chat, "done");
  return (
    <section className="happened-card" aria-label="What happened" data-state={chat.state}>
      <header>
        <Icon name="happened" size="sm" />
        <h3>What happened</h3>
        <span className="meta">{meta.join(" · ")}</span>
        {reviewing ? (
          <Term word="review" marked={false}>
            <Badge tone="review">In review</Badge>
          </Term>
        ) : (
          <Badge>Done</Badge>
        )}
      </header>
      {outcome !== undefined && (
        <Markdown
          text={outcome?.said || ending(outcome?.ended ?? chat.lead?.status, agents)}
          shorten={shorten}
        />
      )}
      {outcome && (
        <dl>
          <Row name="Changed">
            {repos.map((repo) => (
              <RepoButton key={repo.name ?? ""} repo={repo} onClick={() => onRepo(repo.name)} />
            ))}
            {repos.length === 0 &&
              (changed === null ? (
                "nothing"
              ) : (
                <span>
                  {files(changed.files)} <Counts added={changed.added} removed={changed.removed} />
                </span>
              ))}
            {left > 0 && <span data-tone="waits">{files(left)} not committed</span>}
          </Row>
          {outcome.diagram !== null && (
            <Row name="Diagram">
              <button
                type="button"
                className="chat-repo"
                title="Show what changed in the Diagram tab"
                onClick={() => {
                  askDiagram(chat.id, DELTA);
                  onShow("diagram");
                }}
              >
                <Icon name="map" size="sm" />
                <span className="chat-repo-name">What changed</span> {drawnSaid(outcome.diagram)}
              </button>
            </Row>
          )}
          {pulls.length > 0 && (
            <Row name={pulls.length === 1 ? "Pull request" : "Pull requests"}>
              {pulls
                .map(({ name, pull_request: pull }) =>
                  [pull?.number == null ? "" : `#${pull.number}`, pull?.state, name && `in ${name}`]
                    .filter(Boolean)
                    .join(" "),
                )
                .join(" · ")}
            </Row>
          )}
          {landed.length > 0 && (
            <Row name="Landed">
              {landed
                .map(({ name, landed }) => `in ${landed?.base}${name === null ? "" : ` of ${name}`}`)
                .join(" · ")}
            </Row>
          )}
          <Row name="Checks">
            <span>
              {checksSaid(outcome, page.entries).map(({ text, tone }, n) => (
                <span key={n}>
                  {n > 0 && " · "}
                  <span data-tone={tone}>{text}</span>
                </span>
              ))}
            </span>
          </Row>
          {open.length > 0 && (
            <Row name="Open">
              <ul>
                {open.map(({ text, agentId }, n) => (
                  <li key={n}>
                    <Markdown
                      text={agents > 1 ? text.replace(/\.$/, "") : text}
                      inline
                      shorten={shorten}
                    />
                    {agents > 1 && ` (from ${who.name(agentId)})`}
                  </li>
                ))}
              </ul>
            </Row>
          )}
        </dl>
      )}
      {failed !== null && (
        <p className="error" role="alert">
          {shorten(failed.text)}
        </p>
      )}
      <footer>
        {next !== null && <span className="next">Next:</span>}
        {next === "test" && (
          <Button variant="primary" onClick={() => onShow("preview")}>
            <Icon name="run" size="sm" />
            Test it in the Preview
          </Button>
        )}
        {(next === "land" || (next === "test" && repos.some((repo) => repo.commits > 0))) && (
          <LandButton
            project={project}
            chatId={chat.id}
            variant={next === "land" ? "primary" : undefined}
            onShowPull={() => onShow("pr")}
          />
        )}
        {next === "mark_done" && reviewing && (
          <Button variant="primary" onClick={done}>
            Mark done
          </Button>
        )}
        {next === "commit" && (
          <Button variant="primary" onClick={() => onShow("changes")}>
            Commit the changes
          </Button>
        )}
        {next === "ask" ? (
          <Button variant="primary" onClick={onAsk}>
            Tell the lead how to go on
          </Button>
        ) : (
          <Button variant="ghost" onClick={onAsk}>
            Ask for changes
          </Button>
        )}
        {next !== "mark_done" && reviewing && (
          <span className="last">
            <Button variant="ghost" onClick={done}>
              Mark done
            </Button>
          </span>
        )}
      </footer>
      {dialog}
    </section>
  );
}

const Row = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </div>
);

function RepoButton({ repo, onClick }: { repo: OutcomeRepo; onClick(): void }) {
  return (
    <button type="button" className="chat-repo" title="Show in Changes" onClick={onClick}>
      {repo.name !== null && <Icon name="folder" size="sm" />}
      <span className="chat-repo-name">{repo.name ?? files(repo.files)}</span>{" "}
      <Counts added={repo.added} removed={repo.removed} />
    </button>
  );
}
