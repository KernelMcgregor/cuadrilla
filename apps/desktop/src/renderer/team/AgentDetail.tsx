// The Team tab's right side, as docs/design/43-team-agent-detail.png draws it: what the picked
// agent is for and what it did: its result, commits and files, its messages, and its brief folded.

import { useContext, type ReactNode } from "react";

import { openChange } from "../changes/selection";
import { ShortenContext } from "../chat/paths";
import { isObject, resultOf } from "../chat/result";
import { Commits, ResultCard, TextResult } from "../chat/ResultCard";
import { clock, spoken } from "../chat/words";
import { runsOn } from "../chats/models";
import { Avatar } from "../design/Avatar";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Counts } from "../design/Counts";
import { Icon } from "../design/Icon";
import { Markdown } from "../design/Markdown";
import { wordOf } from "../design/glossary";
import { Term } from "../design/Term";
import { repoOfCommit } from "../graph/asked";
import { useOpenCommit, useReveal } from "../layout/reveal";
import { childRepos, type AgentView, type LiveState } from "../tasks/state";
import { contextLabel } from "../tasks/tree";
import { useAgentActions } from "./AgentActions";
import { ownsLabel, purposeOf, roleWord, standing, type Member, type Said } from "./team";
import { commitOf, type AgentWork } from "./work";

interface Props {
  member: Member;
  team: readonly Member[];
  chatId: string;
  project: string | null;
  state: LiveState | null;
  /** Null until the service has told it. */
  work: AgentWork | null;
  using: string | null;
  looks: ReadonlyMap<string, number>;
  nameOf(id: string): string;
  /** The messages it sent and got. */
  messages: readonly Said[];
  /** Shows every message of the chat; none when there are none. */
  onAll?(): void;
  /** Opens its conversation in the Chat tab. */
  onOpen(): void;
}

export function AgentDetail(props: Props) {
  // An archived agent takes no action.
  return props.member.agent === null ? (
    <Detail {...props} />
  ) : (
    <LiveDetail {...props} agent={props.member.agent} />
  );
}

function LiveDetail({ agent, ...rest }: Props & { agent: AgentView }) {
  const { menu, below } = useAgentActions(agent, rest.state, rest.member.name);
  return <Detail {...rest} menu={menu} below={below} />;
}

function Detail({
  member,
  team,
  chatId,
  project,
  state,
  work,
  using,
  looks,
  nameOf,
  messages,
  onAll,
  onOpen,
  menu,
  below,
}: Props & { menu?: ReactNode; below?: ReactNode }) {
  const shorten = useContext(ShortenContext);
  const reveal = useReveal();
  const openCommit = useOpenCommit();
  const { id, name, agent } = member;
  const now = standing(member, team, state, using);
  const parent = work?.parent_id ?? agent?.parent_id ?? null;
  const owned = work?.owned_paths ?? agent?.owned_paths;
  const about = [
    purposeOf(member, chatId),
    agent === null ? "" : runsOn(state, agent),
    parent === null ? "" : `started by ${nameOf(parent)}`,
    owned ? ownsLabel(owned, false) : "",
  ].filter(Boolean);

  const folder = state?.projects.find((each) => each.name === project);
  const repos = childRepos(folder).map((repo) => repo.name);
  const hasGit = folder !== undefined && (folder.git !== false || repos.length > 0);
  const commits = work?.commits ?? [];
  function showCommit(hash: string) {
    const known = commitOf(commits, hash);
    if (known !== undefined) return openCommit(known.sha, known.repo ?? undefined);
    void repoOfCommit(project ?? "", hash, repos).then((repo) => openCommit(hash, repo));
  }
  function showFile(path: string) {
    openChange(chatId, path, id);
    reveal("changes");
  }

  const answer = work?.result?.answer?.data;
  const said = isObject(answer) ? resultOf(answer).commits : [];
  // Those its result leaves out, such as a lead's, which has no list of them.
  const others = commits.filter(
    ({ sha }) => !said.some(({ hash }) => hash !== "" && sha.startsWith(hash.toLowerCase())),
  );
  const onCommit = hasGit ? showCommit : undefined;

  return (
    <article className="agent-detail" aria-label={name}>
      <header>
        <Avatar name={name} look={looks.get(id) ?? null} size="lg" />
        <div className="agent-about">
          <div className="agent-title">
            <h3>{name}</h3>
            <Term word={wordOf(roleWord(member.role))} marked={false}>
              <Badge>{roleWord(member.role)}</Badge>
            </Term>
            <Badge tone={now.tone === "done" ? "passed" : now.tone}>{now.word}</Badge>
          </div>
          <p title={contextLabel(agent?.context ?? null) ?? undefined}>
            {shorten(about.join(" · "))}
          </p>
        </div>
        <Button onClick={onOpen}>Show its turn in the chat</Button>
        {menu}
      </header>
      {below}
      <div className="agent-did">
        {now.doing !== null && <p className="agent-doing">{shorten(now.doing)}</p>}
        <Outcome work={work} onCommit={onCommit} />
        {others.length > 0 && (
          <section aria-label="Commits">
            <h4>Commits</h4>
            <Commits
              commits={others.map(({ sha, subject }) => ({ hash: sha, subject }))}
              onCommit={onCommit}
            />
          </section>
        )}
        {work !== null && work.files.length > 0 && (
          <section aria-label="Files it changed">
            <h4>Files it changed</h4>
            <ul className="agent-files">
              {work.files.map(({ path, added, removed }) => (
                <li key={path}>
                  <button type="button" title={path} onClick={() => showFile(path)}>
                    <Icon name="page" />
                    <code>{shorten(path)}</code>
                    {added !== null && removed !== null && (
                      <Counts added={added} removed={removed} />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {onAll !== undefined && (
          <section>
            <h4>
              Messages
              <Button variant="link" onClick={onAll}>
                All messages
              </Button>
            </h4>
            {messages.length > 0 && <Messages messages={messages} nameOf={nameOf} looks={looks} />}
          </section>
        )}
        {work?.brief && <Brief text={work.brief} from={parent === null ? null : nameOf(parent)} />}
      </div>
    </article>
  );
}

/** How it ended: its structured answer as a card, or what it said. */
export function Outcome({ work, onCommit }: { work: AgentWork | null; onCommit?(hash: string): void }) {
  const result = work?.result;
  if (!result) return null;
  if (result.answer !== null) return <ResultCard data={result.answer.data} onCommit={onCommit} />;
  const text = result.text ?? result.error;
  if (!text) return null;
  const failed = result.status === "failed";
  const tone = result.status === "done" ? "passed" : failed ? "failed" : undefined;
  return <TextResult text={text} status={{ text: spoken(result.status), tone }} />;
}

/** Messages, a line each: who to whom, the words and the time. */
export function Messages({
  messages,
  nameOf,
  looks,
}: {
  messages: readonly Said[];
  nameOf(id: string): string;
  looks: ReadonlyMap<string, number>;
}) {
  const shorten = useContext(ShortenContext);
  return (
    <ol className="agent-messages" aria-label="Messages">
      {messages.map((each) => {
        const from = nameOf(each.sender_id);
        const to = each.recipients.map(nameOf).join(", ");
        return (
          <li key={each.id} aria-label={`${from} to ${to}`}>
            <Avatar name={from} look={looks.get(each.sender_id) ?? null} size="head" />
            <span className="message-who">
              {from} → {to}
            </span>
            <div className="message-said">
              <Markdown text={each.body} shorten={shorten} />
              {each.attachment_path && (
                <p>
                  <code>{shorten(each.attachment_path)}</code>
                </p>
              )}
              {(each.contract || each.mode === "blocking") && (
                <p>
                  {each.contract && <Badge>contract</Badge>}{" "}
                  {each.mode === "blocking" && <Badge>blocking</Badge>}
                </p>
              )}
            </div>
            <span className="when">
              {each.delivered_at === null && "not read yet · "}
              {clock(each.created_at)}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Brief({ text, from }: { text: string; from: string | null }) {
  const shorten = useContext(ShortenContext);
  const lines = text.trim().split("\n").length;
  return (
    <details className="agent-brief">
      <summary>
        <Icon name="collapsed" />
        <span>{from === null ? "What it was asked" : `Its brief from ${from}`}</span>
        <span className="lines">
          {lines} {lines === 1 ? "line" : "lines"}
        </span>
      </summary>
      <Markdown text={text} shorten={shorten} />
    </details>
  );
}
