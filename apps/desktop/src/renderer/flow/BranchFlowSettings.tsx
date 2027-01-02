// Settings > Branch flow (docs/design/55): where the project's chats start and land and where its
// releases go, a row per repository. Where a skill of the project names another branch it wins, with
// its line and a switch to let yours win, as on the Automation page.

import { useState, type KeyboardEvent, type ReactNode } from "react";

import { problem } from "../chats/api";
import { Badge } from "../design/Badge";
import { Icon } from "../design/Icon";
import { Menu, type MenuItem } from "../design/Menu";
import { Segmented } from "../design/Segmented";
import { Switch } from "../design/Switch";
import { useLiveState } from "../tasks/useLiveState";
import {
  changeFlow,
  flowWins,
  releasing,
  useBranchFlow,
  type BranchFlow,
  type Choice,
  type RepoFlow,
} from "./flow";

export function BranchFlowSettings({ project }: { project: string }) {
  const { running, starts } = useLiveState();
  const { flow, error } = useBranchFlow(project, starts);
  const [refused, setRefused] = useState<string | null>(null);
  const said = refused ?? error;
  const alert = said !== null && (
    <p className="error" role="alert">
      {said}
    </p>
  );
  if (flow === null) return alert || <p className="placeholder">Loading the branch flow…</p>;

  const run = (action: Promise<void>) => {
    setRefused(null);
    action.catch((failure: unknown) => setRefused(problem(failure)));
  };
  // The branches that most of it goes by, for the drawing and the words.
  const released = releasing(flow);
  const main = released[0] ?? flow.repos[0];
  // Those where chats land straight into the release branch come last.
  const rows = [...released, ...flow.repos.filter((each) => !released.includes(each))];
  const work = main?.work.branch ?? null;
  const into = main?.release.branch ?? null;
  const direct = work === into;

  return (
    <div className="flow" onKeyDown={keepOpen}>
      {alert}
      <p className="flow-about">
        Where chats start and land, and where releases go. Chats branch from the work branch and
        land back into it; <strong>Release</strong> opens one pull request from the work branch into
        the release branch in every repo with changes.
      </p>
      {work === null ? (
        <p className="placeholder">No repository with a branch yet.</p>
      ) : (
        <>
          <ol className="flow-steps" aria-label="The flow">
            <li data-kind="chat">a chat&apos;s branch</li>
            <li data-kind={direct ? "release" : "work"} data-by="Land">
              <code>{work}</code>
            </li>
            {!direct && (
              <li data-kind="release" data-by="Release">
                <code>{into}</code>
              </li>
            )}
          </ol>
          <table className="flow-repos">
            <thead>
              <tr>
                <th scope="col">Repo</th>
                <th scope="col">Work branch</th>
                <th scope="col">Release branch</th>
                <td />
              </tr>
            </thead>
            <tbody>
              {rows.map((repo) => (
                <RepoRow
                  key={repo.name ?? ""}
                  project={project}
                  repo={repo}
                  disabled={!running}
                  run={run}
                />
              ))}
            </tbody>
          </table>
        </>
      )}
      <Skills project={project} flow={flow} disabled={!running} run={run} />
      <Line title="Show a Release button">
        <Switch
          label="Show a Release button"
          on={flow.release_button}
          disabled={!running}
          onChange={(release_button) => run(changeFlow(project, { release_button }))}
        />
        <span>
          in Pull requests and the top bar when{" "}
          {direct ? "the work branch is ahead of the release branch" : `${work} is ahead of ${into}`}
        </span>
      </Line>
      <Line title="Name chat branches">
        <Segmented
          label="Name chat branches"
          options={flow.prefixes.map((each) => [each, `${each}<title>`] as const)}
          value={flow.prefix}
          disabled={!running}
          onChange={(prefix) => run(changeFlow(project, { prefix }))}
        />
      </Line>
      {flow.protected.length > 0 && (
        <Line title="Protected">
          {flow.protected.map((each) => (
            <code key={each}>{each}</code>
          ))}
          <span>agents and quick actions never push here</span>
        </Line>
      )}
      <p className="flow-foot">
        Saved on this Mac with the project&apos;s profile. A skill can still say otherwise, and shows
        as “Set by skill”.
      </p>
    </div>
  );
}

/** Escape closes the open menu, not Settings too. */
function keepOpen(event: KeyboardEvent<HTMLElement>) {
  if (event.key === "Escape" && event.currentTarget.querySelector('[aria-expanded="true"]')) {
    event.stopPropagation();
  }
}

function Line({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flow-line">
      <h3>{title}</h3>
      <div>{children}</div>
    </section>
  );
}

type Run = (action: Promise<void>) => void;

function RepoRow({
  project,
  repo,
  disabled,
  run,
}: {
  project: string;
  repo: RepoFlow;
  disabled: boolean;
  run: Run;
}) {
  const name = repo.name ?? project;
  const pick = (key: "work" | "release", title: string) => (
    <BranchPick
      label={`${title} of ${name}`}
      choice={repo[key]}
      branches={repo.branches}
      disabled={disabled}
      onPick={(branch) => run(changeFlow(project, { repo: repo.name, [key]: branch }))}
    />
  );
  const straight = repo.work.branch === repo.release.branch;
  return (
    <tr>
      <th scope="row">
        <span>
          <Icon name="folder" size="sm" />
          {name}
        </span>
      </th>
      <td>{pick("work", "Work branch")}</td>
      <td>{pick("release", "Release branch")}</td>
      <td>
        {repo.lacks !== null &&
          `no ${repo.lacks}: lands ${straight ? "straight " : ""}into ${repo.work.branch}`}
      </td>
    </tr>
  );
}

function BranchPick({
  label,
  choice,
  branches,
  disabled,
  onPick,
}: {
  label: string;
  choice: Choice;
  branches: string[];
  disabled: boolean;
  /** null: the default again. */
  onPick(branch: string | null): void;
}) {
  const bySkill = choice.source === "skill";
  const items: MenuItem[] = branches.map((each) => [
    each,
    () => onPick(each),
    each === choice.branch,
  ]);
  if (choice.source === "you") items.push(["Use the default", () => onPick(null)]);
  return (
    <>
      <Menu
        label={label}
        name={`${label}: ${choice.branch ?? "none"}`}
        disabled={disabled || bySkill}
        text={
          <>
            <Icon name="source" size="sm" />
            <code>{choice.branch ?? "none"}</code>
            <span className="flow-caret" aria-hidden="true">
              ▾
            </span>
          </>
        }
        items={items}
      />
      {bySkill && <Badge tone="waiting">Set by skill</Badge>}
    </>
  );
}

/** Each skill that names another branch than yours, once, and which of the two wins. */
function Skills({
  project,
  flow,
  disabled,
  run,
}: {
  project: string;
  flow: BranchFlow;
  disabled: boolean;
  run: Run;
}) {
  const said = new Map<string, { dial: "work_branch" | "release_branch"; title: string; choice: Choice }>();
  for (const repo of flow.repos) {
    for (const [dial, title, choice] of [
      ["work_branch", "Work branch", repo.work],
      ["release_branch", "Release branch", repo.release],
    ] as const) {
      const key = `${dial} ${choice.skill?.file}`;
      if (choice.skill !== null && !said.has(key)) said.set(key, { dial, title, choice });
    }
  }
  return [...said].map(([key, { dial, title, choice }]) => (
    <div key={key} className="automation-skill">
      <Icon name="warning" size="sm" />
      <p title={choice.skill!.file}>
        <strong>{choice.skill!.skill}</strong> skill: <q>{choice.skill!.line}</q>
      </p>
      <span aria-hidden="true">Profile wins</span>
      <Switch
        label={`${title}: profile wins over the ${choice.skill!.skill} skill`}
        on={choice.source !== "skill"}
        disabled={disabled}
        onChange={(on) => run(flowWins(project, dial, choice.skill!.file, on))}
      />
    </div>
  ));
}
