// Settings > Automation (docs/design/31): a project's profile, or with no project the owner's
// defaults, which every project without a profile of its own follows. The presets as cards, and
// under them each dial. A dial that differs from its preset makes the profile Custom. Where a skill
// of the project says otherwise, it wins, with its line and a switch to let the profile win.

import { useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";

import { Badge } from "../design/Badge";
import { Button, IconButton } from "../design/Button";
import { Icon, type IconName } from "../design/Icon";
import { Menu } from "../design/Menu";
import { Segmented } from "../design/Segmented";
import { Switch } from "../design/Switch";
import { useLiveState } from "../tasks/useLiveState";
import { PRESET_NAMES, PRESETS, useProfile, type Conflict, type Preset } from "./automation";

const CARDS: Record<Preset, { icon: IconName; about: string }> = {
  "hands-on": {
    icon: "you",
    about: "You test in the Preview, commit what you choose and open the PR.",
  },
  review: { icon: "review", about: "Agents commit each step and open a draft PR when done." },
  autopilot: { icon: "autopilot", about: "Agents open the PR and merge into the branches you list." },
};

type Options = readonly (readonly [value: string, text: string])[];

const PERMISSIONS: Options = [
  ["edit", "Read and edit"],
  ["safe_commands", "Edit and safe commands"],
  ["all_but_denied", "Everything but the deny list"],
];
const PLAN_FIRST: Options = [
  ["always", "Always"],
  ["large", "Large tasks"],
  ["no", "No"],
];
const COMMIT: Options = [
  ["you", "You choose"],
  ["step", "Each step"],
];
const PUSH: Options = [
  ["pr", "When the PR opens"],
  ["commit", "Every commit"],
];
const PULL_REQUEST: Options = [
  ["you", "You click"],
  ["draft", "Draft when done"],
  ["ready", "Ready when checks pass"],
];
const MERGE: Options = [
  ["never", "Never"],
  ["listed", "Into listed branches"],
];
const LAND: Options = [
  ["pull_request", "Pull request"],
  ["merge", "Merge into the base"],
];
const CHECKS: Options = [
  ["tests", "Tests"],
  ["lint", "Lint"],
  ["types", "Type check"],
  ["build", "Build"],
  ["review", "Review agent"],
  ["preview", "Preview without errors"],
  ["owner", "Your OK"],
];
const TRIES = [1, 3, 5];

/** What each row leads to, under its name, in the words of docs/automation.md. */
const ABOUT = {
  "Agents may":
    "What agents do without asking you. The deny list is what they may not do, such as a forced push.",
  "Plan first": "Whether you approve a plan before work starts.",
  "Preview starts by itself": "Runs the app when a change is ready to test.",
  Commit: "Who commits: you, or cuadrilla after each step.",
  Push: "When commits go to the remote.",
  "Pull request": "Who opens it, and if it starts as a draft.",
  Merge: "Whether cuadrilla may merge without you.",
  "How work lands": "Through a pull request, or straight into the branch the chat started from.",
  "Done means": "What must pass before work counts as finished.",
  "Tries before asking you": "How often agents may fix failed checks first.",
} as const;
type Title = keyof typeof ABOUT;

export function AutomationSettings({ project }: { project?: string }) {
  const { running, starts } = useLiveState();
  const { profile, error, change } = useProfile(
    project === undefined ? {} : { project },
    starts,
  );
  const problem = error !== null && (
    <p className="error" role="alert">
      {error}
    </p>
  );
  if (profile === null) {
    return problem || <p className="placeholder">Loading the profile…</p>;
  }

  const value = (dial: string) => profile.dials[dial]?.value;
  const set = (dial: string, next: unknown) => void change({ dials: { [dial]: next } });
  const choice = (title: Title, dial: string, options: Options, extra?: ReactNode) => {
    const { source, skill } = profile.dials[dial] ?? {};
    const overnight = source === "overnight";
    const bySkill = source === "skill";
    const conflicts = profile.conflicts.filter((each) => each.dial === dial);
    return (
      <Row
        title={title}
        extra={
          <>
            {extra}
            {conflicts.map((each) => (
              <SkillSays
                key={each.file}
                conflict={each}
                title={title}
                disabled={!running}
                onChange={(on) => void change({ profile_wins: { dial, file: each.file, on } })}
              />
            ))}
          </>
        }
        bySkill={bySkill}
      >
        <Segmented
          label={title}
          options={options}
          value={String(value(dial))}
          disabled={!running || overnight || bySkill}
          onChange={(next) => set(dial, next)}
        />
        {overnight && <Badge tone="waiting">Set by overnight mode</Badge>}
        {bySkill && <Badge tone="waiting">Set by skill: {skill}</Badge>}
      </Row>
    );
  };

  const done = CHECKS.filter(([check]) => (value("done_means") as string[]).includes(check));
  const left = CHECKS.filter((each) => !done.includes(each));
  const tries = Number(value("tries"));

  return (
    <div className="automation">
      {problem}
      <div className="automation-cards" role="group" aria-label="Profile">
        {PRESETS.map((each) => (
          <button
            key={each}
            type="button"
            className="automation-card"
            aria-pressed={each === profile.preset}
            data-based-on={each === profile.basedOn}
            disabled={!running}
            onClick={() => void change({ preset: each })}
          >
            <span className="automation-card-name">
              <Icon name={CARDS[each].icon} />
              {PRESET_NAMES[each]}
              {each === profile.preset && (
                <span className="automation-card-mark">
                  <Icon name="check" size="sm" />
                </span>
              )}
              {profile.preset === "custom" && each === profile.basedOn && <Badge>Custom</Badge>}
            </span>
            <span className="automation-card-about">{CARDS[each].about}</span>
          </button>
        ))}
      </div>
      {choice("Agents may", "permissions", PERMISSIONS)}
      {choice("Plan first", "plan_first", PLAN_FIRST)}
      <Row title="Preview starts by itself">
        <Switch
          label="Preview starts by itself"
          on={value("preview_autostart") === true}
          disabled={!running}
          onChange={(on) => set("preview_autostart", on)}
        />
      </Row>
      {choice("Commit", "commit", COMMIT)}
      {choice("Push", "push", PUSH)}
      {choice("Pull request", "pull_request", PULL_REQUEST)}
      {choice(
        "Merge",
        "merge",
        MERGE,
        value("merge") === "listed" && (
          <Branches
            branches={profile.branches}
            disabled={!running}
            onChange={(merge_branches) => void change({ merge_branches })}
          />
        ),
      )}
      {/* An older service has none. */}
      {profile.dials.land && choice("How work lands", "land", LAND)}
      <Row title="Done means">
        <Chips
          label="Done means"
          items={done}
          disabled={!running}
          // With none, any work would be done.
          onRemove={
            done.length > 1
              ? (check) => set("done_means", done.map(([each]) => each).filter((each) => each !== check))
              : undefined
          }
        />
        {left.length > 0 && (
          <div className="automation-add" onKeyDown={keepOpen}>
            <Menu
              label="Add a check"
              text="Add a check"
              disabled={!running}
              items={left.map(([check, text]) => [
                text,
                () => set("done_means", [...done.map(([each]) => each), check]),
              ])}
            />
          </div>
        )}
      </Row>
      <Row title="Tries before asking you">
        <Segmented
          label="Tries before asking you"
          options={[...new Set([...TRIES, tries])]
            .sort((a, b) => a - b)
            .map((each) => [each, String(each)] as const)}
          value={tries}
          disabled={!running}
          onChange={(next) => set("tries", next)}
        />
      </Row>
    </div>
  );
}

/** Escape closes the open menu, not Settings too. */
function keepOpen(event: KeyboardEvent<HTMLElement>) {
  if (event.key === "Escape" && event.currentTarget.querySelector('[aria-expanded="true"]')) {
    event.stopPropagation();
  }
}

function Row({
  title,
  extra,
  bySkill = false,
  children,
}: {
  title: Title;
  extra?: ReactNode;
  bySkill?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="automation-row" data-by-skill={bySkill || undefined}>
      <h3>{title}</h3>
      <p className="automation-about">{ABOUT[title]}</p>
      <div className="automation-control">{children}</div>
      {extra && <div className="automation-extra">{extra}</div>}
    </section>
  );
}

/** What a skill says otherwise than the profile, and which of the two wins. */
function SkillSays({
  conflict,
  title,
  disabled,
  onChange,
}: {
  conflict: Conflict;
  title: string;
  disabled: boolean;
  onChange(on: boolean): void;
}) {
  return (
    <div className="automation-skill">
      <Icon name="warning" size="sm" />
      <p title={conflict.file}>
        <strong>{conflict.skill}</strong> skill: <q>{conflict.line}</q>
      </p>
      <span aria-hidden="true">Profile wins</span>
      <Switch
        label={`${title}: profile wins over the ${conflict.skill} skill`}
        on={conflict.profile_wins}
        disabled={disabled}
        onChange={onChange}
      />
    </div>
  );
}

/** Short words in a row, each with a way to take it off when there is one. */
function Chips({
  label,
  items,
  disabled,
  onRemove,
}: {
  label: string;
  items: Options;
  disabled: boolean;
  onRemove?(value: string): void;
}) {
  return (
    <ul className="automation-chips" aria-label={label}>
      {items.map(([value, text]) => (
        <li key={value}>
          {text}
          {onRemove !== undefined && (
            <IconButton
              icon="close"
              label={`Remove ${text}`}
              disabled={disabled}
              onClick={() => onRemove(value)}
            />
          )}
        </li>
      ))}
    </ul>
  );
}

/** The branches cuadrilla may merge into, by name. */
function Branches({
  branches,
  disabled,
  onChange,
}: {
  branches: string[];
  disabled: boolean;
  onChange(branches: string[]): void;
}) {
  const [typed, setTyped] = useState("");
  const name = typed.trim();
  function add(event: FormEvent) {
    event.preventDefault();
    if (name === "") return;
    onChange([...new Set([...branches, name])]);
    setTyped("");
  }
  return (
    <form className="automation-branches" onSubmit={add}>
      {branches.length > 0 && (
        <Chips
          label="Branches to merge into"
          items={branches.map((each) => [each, each])}
          disabled={disabled}
          onRemove={(branch) => onChange(branches.filter((each) => each !== branch))}
        />
      )}
      <input
        aria-label="Branch to merge into"
        placeholder="Branch name"
        spellCheck={false}
        value={typed}
        disabled={disabled}
        onChange={(event) => setTyped(event.target.value)}
      />
      <Button type="submit" disabled={disabled || name === ""}>
        Add
      </Button>
    </form>
  );
}
