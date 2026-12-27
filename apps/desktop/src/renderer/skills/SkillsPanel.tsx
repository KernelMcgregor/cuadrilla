// The Skills panel: a project's skill registry from agentd's `/api/skills`, listed by source
// with each skill's trust and usage, a filter, a skill's details, and the skills that could not
// be read. It reads the registry when it opens, when the project changes, and on Refresh.

import { Fragment, useCallback, useEffect, useRef, useState } from "react";

import { Badge, type Tone } from "../design/Badge";
import { Button } from "../design/Button";
import { Markdown } from "../design/Markdown";
import { useLiveState } from "../tasks/useLiveState";
import { asSkillList, groupOf, TRUSTS, type SkillList, type SkillRow } from "./skills";

const TRUST_TONE: Record<string, Tone | undefined> = { yours: "passed", unreviewed: "waiting" };

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export function SkillsPanel() {
  const { state, running, starts } = useLiveState();
  const projects = state?.projects.map((project) => project.name) ?? [];
  const [picked, setPicked] = useState("");
  // The picked project while it is registered, else the first one.
  const project = projects.includes(picked) ? picked : (projects[0] ?? "");
  const [list, setList] = useState<SkillList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [trust, setTrust] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const latest = useRef(0);

  const read = useCallback(async () => {
    if (!project) return;
    const ticket = ++latest.current;
    try {
      const path = `/api/skills?${new URLSearchParams({ project })}`;
      const next = asSkillList(await window.openfleet.agentd.call("GET", path));
      if (ticket !== latest.current) return;
      setList(next);
      setError(null);
    } catch (failure) {
      if (ticket === latest.current) setError(message(failure));
    }
  }, [project]);

  useEffect(() => {
    void read();
  }, [read, starts]);

  if (state !== null && projects.length === 0) {
    return (
      <p className="placeholder">
        No project yet. Add one with <code>project add</code> on the command line.
      </p>
    );
  }

  const needle = filter.trim().toLowerCase();
  const shown = (list?.skills ?? []).filter(
    (skill) =>
      (trust === "" || skill.trust === trust) &&
      (needle === "" ||
        [skill.name, skill.description, ...skill.tags].some((text) =>
          text.toLowerCase().includes(needle),
        )),
  );
  const groups = new Map<string, SkillRow[]>();
  for (const skill of shown) {
    const group = groupOf(skill);
    groups.set(group, [...(groups.get(group) ?? []), skill]);
  }

  return (
    <div className="skills" data-stale={!running}>
      {!running && <p className="stale">The service is not running; this may be out of date.</p>}
      <div className="skills-filters" role="group" aria-label="Filter skills">
        <label>
          Project
          <select value={project} onChange={(event) => setPicked(event.target.value)}>
            {projects.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Filter
          <input
            type="search"
            value={filter}
            placeholder="Name, description or tag"
            onChange={(event) => setFilter(event.target.value)}
          />
        </label>
        <label>
          Trust
          <select value={trust} onChange={(event) => setTrust(event.target.value)}>
            <option value="">All</option>
            {TRUSTS.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => void read()}>
          Refresh
        </button>
      </div>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {list === null ? (
        error === null && <p className="placeholder">Reading the skills…</p>
      ) : (
        <>
          {shown.length === 0 && (
            <p className="placeholder">
              {list.skills.length === 0 ? "This project has no skills." : "No skill matches."}
            </p>
          )}
          {[...groups].map(([group, skills]) => (
            <table key={group} className="skill-table" aria-label={group}>
              <caption>{group}</caption>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Trust</th>
                  <th scope="col" title="Agents of this project it was routed to">
                    Routed
                  </th>
                  <th scope="col" title="Times this project's agents invoked it">
                    Invoked
                  </th>
                </tr>
              </thead>
              <tbody>
                {skills.map((skill) => (
                  <Fragment key={skill.file}>
                    <tr>
                      <th scope="row">
                        <Button
                          variant="link"
                          aria-expanded={open === skill.file}
                          onClick={() => setOpen(open === skill.file ? null : skill.file)}
                        >
                          {skill.name}
                        </Button>
                      </th>
                      <td>
                        <Badge tone={TRUST_TONE[skill.trust]}>{skill.trust}</Badge>
                      </td>
                      <td>{skill.usage.routed}</td>
                      <td>{skill.usage.invoked}</td>
                    </tr>
                    {open === skill.file && (
                      <tr className="details-row">
                        <td colSpan={4}>
                          <SkillDetails skill={skill} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          ))}
          {list.problems.length > 0 && (
            <section className="problems">
              <h3>Could not be read</h3>
              <ul aria-label="Skills that could not be read">
                {list.problems.map((problem) => (
                  <li key={problem.file}>
                    <code>{problem.file}</code>: {problem.reason}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function SkillDetails({ skill }: { skill: SkillRow }) {
  const { source } = skill;
  return (
    <section className="skill-details" aria-label={skill.name}>
      <p>
        <Markdown text={skill.description} inline />
      </p>
      <dl>
        <dt>File</dt>
        <dd>
          <code>{skill.file}</code>, about {skill.tokens} tokens
        </dd>
        {skill.paths.length > 0 && (
          <>
            <dt>Paths</dt>
            <dd>
              {skill.paths.map((path) => (
                <code key={path}>{path}</code>
              ))}
            </dd>
          </>
        )}
        {skill.tags.length > 0 && (
          <>
            <dt>Tags</dt>
            <dd>
              {skill.tags.map((tag) => (
                <Badge key={tag}>{tag}</Badge>
              ))}
            </dd>
          </>
        )}
        {source.kind === "vendored" && (
          <>
            <dt>Upstream</dt>
            <dd>{source.upstream ? <code>{source.upstream}</code> : "not given"}</dd>
            <dt>Commit</dt>
            <dd>{source.commit ? <code>{source.commit}</code> : "not pinned"}</dd>
          </>
        )}
      </dl>
      {skill.claude_only.length > 0 && (
        <p className="note">Claude Code only: {skill.claude_only.join(", ")}</p>
      )}
    </section>
  );
}
