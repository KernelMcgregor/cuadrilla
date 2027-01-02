// The env file that new copies of a repository get, in Settings > Worktrees (docs/design/68).

import { Segmented } from "../design/Segmented";
import { Select } from "../design/Select";
import type { EnvMode, RepoEnv } from "./envFiles";

const MODES: readonly (readonly [EnvMode, string])[] = [
  ["mine", "Copy mine"],
  ["own", "Its own"],
  ["lead", "Let the lead decide"],
];

export function EnvChoice({
  env,
  disabled,
  onChange,
}: {
  env: RepoEnv;
  disabled: boolean;
  onChange(what: Partial<{ mode: EnvMode; files: string[]; start: string }>): void;
}) {
  const chosen = env.files.filter((each) => each.chosen).map((each) => each.path);
  const toggle = (path: string) =>
    onChange({ files: chosen.includes(path) ? chosen.filter((each) => each !== path) : [...chosen, path] });
  return (
    <div className="worktree-env">
      <span>Env file</span>
      <div>
        <Segmented<EnvMode>
          label={`Env file of ${env.name}`}
          options={MODES}
          value={env.mode}
          disabled={disabled}
          onChange={(mode) => onChange({ mode })}
        />
        {env.mode === "lead" && (
          <p>
            The lead copies yours, unless the task changes the database or its data. Then the chat gets its
            own, and says so.
          </p>
        )}
        {env.mode === "mine" && env.files.length === 0 && <p>You have none here yet.</p>}
        {env.mode === "mine" &&
          env.files.map(({ path, values, chosen: on }) => (
            <label key={path}>
              <input type="checkbox" checked={on} disabled={disabled} onChange={() => toggle(path)} />
              <code>{path}</code>
              {values > 0 && (
                <span>
                  {values} {values === 1 ? "value" : "values"}
                </span>
              )}
            </label>
          ))}
        {env.mode !== "mine" && <Start env={env} disabled={disabled} onChange={onChange} />}
      </div>
    </div>
  );
}

function Start({
  env,
  disabled,
  onChange,
}: {
  env: RepoEnv;
  disabled: boolean;
  onChange(what: { start: string }): void;
}) {
  if (env.start === "") {
    return (
      <p className="start">
        There is no file for its own to start from. Add one, such as <code>.env.example</code>.
      </p>
    );
  }
  const starts = env.starts.includes(env.start) ? env.starts : [env.start, ...env.starts];
  return (
    <p className="start">
      Its own starts from{" "}
      {starts.length === 1 ? (
        <code>{env.start}</code>
      ) : (
        <Select
          aria-label={`The env file of its own in ${env.name} starts from`}
          value={env.start}
          disabled={disabled}
          onChange={(event) => onChange({ start: event.target.value })}
        >
          {starts.map((each) => (
            <option key={each}>{each}</option>
          ))}
        </Select>
      )}
    </p>
  );
}
