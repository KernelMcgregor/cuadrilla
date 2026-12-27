// Settings > Run commands: what the project runs to be tried, one row per command. Those found in
// its files are there to confirm or edit; nothing runs before that, so unlike the other sections
// this one is saved with a button.

import { useState, type FormEvent } from "react";

import { problem } from "../chats/api";
import { Button, IconButton } from "../design/Button";
import { Menu, type MenuItem } from "../design/Menu";
import { Select } from "../design/Select";
import { useLiveState } from "../tasks/useLiveState";
import { confirmRuns, useRunCommands, type RunCommand } from "./runs";

/** A row as typed: its port is a text. `key` stays while its fields change. */
interface Row extends Omit<RunCommand, "port"> {
  key: number;
  port: string;
}

let keys = 0;
const asRow = (each: RunCommand): Row => ({ ...each, key: ++keys, port: String(each.port ?? "") });

export function RunCommandSettings({ project }: { project: string }) {
  const { running, starts } = useLiveState();
  const { runs, error } = useRunCommands(project, starts);
  /** What was changed and not saved yet; null: nothing. */
  const [draft, setDraft] = useState<Row[] | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const said = refused ?? error;
  const alert = said !== null && (
    <p className="error" role="alert">
      {said}
    </p>
  );
  if (runs === null) return alert || <p className="placeholder">Loading the run commands…</p>;

  const rows = draft ?? runs.commands.map((each, at) => ({ ...asRow(each), key: -1 - at }));
  const several = runs.repos.length > 1;
  const change = (key: number, fields: Partial<Row>) =>
    setDraft(rows.map((row) => (row.key === key ? { ...row, ...fields } : row)));

  async function send(commands: RunCommand[] | null) {
    setRefused(null);
    setBusy(true);
    try {
      await confirmRuns(project, commands);
      setDraft(null);
    } catch (failure) {
      setRefused(problem(failure));
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void send(
      rows.map(({ repo, name, command, port }) => ({
        repo,
        name,
        command,
        port: port.trim() === "" ? null : Number(port),
      })),
    );
  }

  /** A name for a row in the repository that no other row has. */
  function unused(repo: string): string {
    const name = repo || project;
    const taken = new Set(rows.map((row) => row.name));
    for (let at = 1; ; at++) {
      const next = at === 1 ? name : `${name} ${at}`;
      if (!taken.has(next)) return next;
    }
  }
  const add = (each: RunCommand) => {
    const taken = rows.some((row) => row.name === each.name);
    setDraft([...rows, asRow(taken ? { ...each, name: unused(each.repo) } : each)]);
  };
  const empty = () => {
    const repo = runs.repos.find((each) => each !== "") ?? "";
    add({ repo, name: unused(repo), command: "", port: null });
  };
  const offered = runs.detected.filter(
    (each) => !rows.some((row) => row.repo === each.repo && row.command === each.command),
  );
  const items: MenuItem[] = [
    ...offered.map(
      (each): MenuItem => [
        `${each.command}${several ? ` in ${each.repo || "the folder"}` : ""}`,
        () => add(each),
      ],
    ),
    ["Another command", empty],
  ];

  const off = !running || busy;
  return (
    <form className="run-commands" onSubmit={save} noValidate>
      {alert}
      {rows.length === 0 ? (
        <p className="placeholder">No run command{runs.confirmed ? "." : " found."}</p>
      ) : (
        <table data-several={several}>
          <thead>
            <tr>
              <th scope="col">Name</th>
              {several && <th scope="col">Repository</th>}
              <th scope="col">Command</th>
              <th scope="col">Port</th>
              <td />
            </tr>
          </thead>
          <tbody>
            {rows.map((row, at) => (
              <tr key={row.key}>
                <td>
                  <input
                    aria-label={`Name of command ${at + 1}`}
                    spellCheck={false}
                    value={row.name}
                    disabled={off}
                    onChange={(event) => change(row.key, { name: event.target.value })}
                  />
                </td>
                {several && (
                  <td>
                    <Select
                      aria-label={`Repository of ${row.name}`}
                      value={row.repo}
                      disabled={off}
                      onChange={(event) => change(row.key, { repo: event.target.value })}
                    >
                      {runs.repos.map((repo) => (
                        <option key={repo} value={repo}>
                          {repo || "The folder"}
                        </option>
                      ))}
                    </Select>
                  </td>
                )}
                <td>
                  <input
                    className="run-command-line"
                    aria-label={`Command of ${row.name}`}
                    spellCheck={false}
                    value={row.command}
                    disabled={off}
                    onChange={(event) => change(row.key, { command: event.target.value })}
                  />
                </td>
                <td>
                  <input
                    aria-label={`Port of ${row.name}`}
                    inputMode="numeric"
                    placeholder="Any"
                    value={row.port}
                    disabled={off}
                    onChange={(event) =>
                      change(row.key, { port: event.target.value.replace(/\D/g, "") })
                    }
                  />
                </td>
                <td>
                  <IconButton
                    icon="close"
                    label={`Remove ${row.name}`}
                    disabled={off}
                    onClick={() => setDraft(rows.filter((other) => other.key !== row.key))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="run-commands-actions">
        <Button
          type="submit"
          variant="primary"
          disabled={off || (runs.confirmed && draft === null)}
        >
          {runs.confirmed ? "Save" : "Confirm"}
        </Button>
        {offered.length === 0 ? (
          <Button disabled={off} onClick={empty}>
            Add a command
          </Button>
        ) : (
          <Menu label="Add a command" text="Add a command" disabled={off} items={items} />
        )}
        {draft !== null ? (
          <Button
            variant="ghost"
            disabled={off}
            onClick={() => {
              setDraft(null);
              setRefused(null);
            }}
          >
            Undo changes
          </Button>
        ) : (
          runs.confirmed && (
            <Button variant="ghost" disabled={off} onClick={() => void send(null)}>
              Find them again
            </Button>
          )
        )}
      </div>
    </form>
  );
}
