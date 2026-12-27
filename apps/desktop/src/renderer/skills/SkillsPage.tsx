// Workflows › Skills and tools (docs/design/ 36 and 37): what shapes the folder's agents, a kind at
// a time: skills with who reads them and what to watch for, instructions, built-in tools, MCP
// servers, hooks and roles. A skill opens as a page. It only reads: the files are the user's.

import { useEffect, useState, type ReactNode } from "react";

import { problem } from "../chats/api";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Empty } from "../design/Empty";
import { Icon, type IconName } from "../design/Icon";
import { List, ListRow } from "../design/List";
import { Markdown } from "../design/Markdown";
import { Tab, Tabs } from "../design/Tabs";
import { useDraft } from "../layout/drafts";
import { SOURCE_LABEL } from "../workflows/library";
import { roleTitle } from "../workflows/roles";
import { PAGES, type PageProps } from "../workflows/Side";
import {
  eventName,
  grouped,
  groupOf,
  harnessName,
  holds,
  placeOf,
  serverSays,
  skillMatches,
  useInventory,
  warningsOf,
  type Inventory,
  type Problem,
  type SkillRow,
} from "./inventory";

type Kind = "skills" | "instructions" | "tools" | "mcp_servers" | "hooks" | "roles";

const KINDS: readonly (readonly [Kind, title: string, search: string, none: string])[] = [
  ["skills", "Skills", "Search skills", "Skills your agents can read show here."],
  ["instructions", "Instructions", "Search instructions", "Files like AGENTS.md and CLAUDE.md show here."],
  ["tools", "Tools", "Search tools", "What each agent program can do by itself shows here."],
  ["mcp_servers", "MCP servers", "Search MCP servers", "Servers that give your agents more tools show here."],
  ["hooks", "Hooks", "Search hooks", "Commands that run as an agent works show here."],
  ["roles", "Roles", "Search roles", "Roles your agents can take show here."],
];

/** The kind a file that can't be read would be of. */
const kindsOf = ({ file }: Problem): Kind[] =>
  file === null ? ["roles"] : file.endsWith("/SKILL.md") ? ["skills"] : ["mcp_servers", "hooks"];

interface Row {
  key: string;
  icon: IconName;
  name: string;
  /** Beside the name, in the code font. */
  place?: string;
  about?: ReactNode;
  warnings?: string[];
  /** The harnesses that read it, by id. */
  readers?: string[];
  off?: boolean;
  onOpen?(): void;
}

export function SkillsPage({
  project,
  starts,
  page,
  onPage,
  onRole,
}: PageProps & { project: string; starts: number; onRole(name: string): void }) {
  const { inventory, error, read } = useInventory(project, starts);
  const [kind, setKind] = useDraft<Kind>("skills:kind", "skills");
  const [open, setOpen] = useDraft<string | null>("skills:open", null);
  /** null: the search is closed. */
  const [search, setSearch] = useState<string | null>(null);
  const [, title, searchLabel, none] = KINDS.find(([id]) => id === kind)!;
  const skill = inventory?.skills.find((each) => each.path === open) ?? null;

  const needle = search?.trim().toLowerCase() ?? "";
  const groups =
    inventory === null ? [] : groupsOf(kind, inventory, needle, { onOpen: setOpen, onRole });
  const problems = inventory?.problems.filter((each) => kindsOf(each).includes(kind)) ?? [];

  return (
    <>
      <aside className="workflows-side" aria-label="Kinds">
        <h2>Skills and tools</h2>
        <List label="Kinds">
          {KINDS.map(([id, name]) => (
            <ListRow
              key={id}
              title={name}
              meta={inventory?.[id].length}
              selected={id === kind}
              onClick={() => {
                setKind(id);
                setOpen(null);
                setSearch(null);
              }}
            />
          ))}
        </List>
      </aside>
      <section className="workflows-main" aria-label="Skills and tools">
        <header className="skills-head">
          <div>
            <h2 id="view-workflows">Workflows</h2>
            {skill === null &&
              (search === null ? (
                <Button onClick={() => setSearch("")}>
                  <Icon name="search" size="sm" />
                  {searchLabel}
                </Button>
              ) : (
                <input
                  type="search"
                  autoFocus
                  aria-label={searchLabel}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  onBlur={() => needle === "" && setSearch(null)}
                  onKeyDown={(event) => event.key === "Escape" && setSearch(null)}
                />
              ))}
          </div>
          <Tabs label="Page">
            {PAGES.map(([id, name]) => (
              <Tab key={id} selected={id === page} onClick={() => onPage(id)}>
                {name}
              </Tab>
            ))}
          </Tabs>
        </header>
        {inventory === null ? (
          error === null ? (
            <div className="skills-body" aria-busy="true">
              <p className="ui-unseen">Reading the skills and tools…</p>
            </div>
          ) : (
            <Empty
              icon="workflows"
              failed
              action={
                <Button variant="primary" onClick={() => void read()}>
                  Try again
                </Button>
              }
            >
              {error}
            </Empty>
          )
        ) : skill !== null ? (
          <SkillView
            key={skill.path}
            project={project}
            starts={starts}
            skill={skill}
            inventory={inventory}
            onBack={() => setOpen(null)}
          />
        ) : groups.length === 0 && problems.length === 0 && error === null ? (
          <Empty icon="workflows">{needle === "" ? none : `Nothing here has “${search?.trim()}”.`}</Empty>
        ) : (
          // In the tab order, to scroll it: some kinds hold nothing to press.
          <div className="skills-body" tabIndex={0}>
            {error !== null && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {groups.map(([group, rows]) => (
              <section key={group} aria-label={`${title}: ${group}`}>
                <h3>
                  {group} <span>{rows.length}</span>
                </h3>
                <ul>
                  {rows.map((row) => (
                    <li key={row.key}>
                      <Line row={row} inventory={inventory} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {problems.length > 0 && (
              <ul className="problems" aria-label="Files that could not be read">
                {problems.map(({ file, reason }) => (
                  <li key={`${file}:${reason}`}>
                    {file !== null && (
                      <>
                        <code>{file}</code>:{" "}
                      </>
                    )}
                    {reason}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>
    </>
  );
}

/** The kind's rows that have the text searched for, under their headings. */
function groupsOf(
  kind: Kind,
  inventory: Inventory,
  needle: string,
  { onOpen, onRole }: { onOpen(path: string): void; onRole(name: string): void },
): [string, Row[]][] {
  const under = <Each,>(rows: Each[], group: (row: Each) => string, row: (each: Each, n: number) => Row) =>
    grouped(rows, group).map(([name, own]): [string, Row[]] => [name, own.map(row)]);
  switch (kind) {
    case "skills":
      return under(
        inventory.skills.filter((skill) => skillMatches(skill, needle)),
        groupOf,
        (skill) => ({
          key: skill.path,
          icon: "document",
          name: skill.name,
          place: placeOf(skill),
          about: <Markdown text={skill.description} inline links={false} />,
          warnings: warningsOf(skill, inventory),
          readers: skill.harnesses,
          onOpen: () => onOpen(skill.path),
        }),
      );
    case "instructions":
      return under(
        inventory.instructions.filter(({ file }) => holds(needle, file)),
        groupOf,
        ({ file, path, harnesses }) => ({
          key: path ?? "",
          icon: "document",
          name: (file ?? "").replace(/^.*\//, ""),
          place: file?.includes("/") ? file : undefined,
          readers: harnesses,
        }),
      );
    case "tools":
      return under(
        inventory.tools.filter(({ name, description }) => holds(needle, name, description)),
        ({ harness }) => harnessName(inventory.harnesses, harness),
        ({ harness, name, description }) => ({
          key: `${harness}:${name}`,
          icon: "command",
          name: description,
          place: name,
        }),
      );
    case "mcp_servers":
      return under(
        inventory.mcp_servers.filter((server) => holds(needle, server.name, server.file, serverSays(server))),
        groupOf,
        (server, n) => ({
          key: `${server.path}:${server.name}:${n}`,
          icon: "parallel",
          name: server.name,
          place: server.file ?? undefined,
          about: serverSays(server),
          readers: server.harnesses,
          off: !server.on,
        }),
      );
    case "hooks":
      return under(
        inventory.hooks.filter((hook) =>
          holds(needle, eventName(hook.event), hook.event, hook.matcher, hook.runs, hook.file),
        ),
        groupOf,
        (hook, n) => ({
          key: `${hook.path}:${hook.event}:${n}`,
          icon: "prompt",
          name:
            hook.matcher === null || hook.matcher === "*"
              ? eventName(hook.event)
              : `${eventName(hook.event)}: ${hook.matcher}`,
          place: hook.file ?? undefined,
          about: hook.type === "prompt" ? hook.runs : <code>{hook.runs}</code>,
          readers: hook.harnesses,
          off: !hook.on,
        }),
      );
    case "roles":
      return under(
        inventory.roles.filter(({ name, description }) =>
          holds(needle, name, roleTitle(name), description),
        ),
        ({ origin }) => (origin === "user" ? "You" : SOURCE_LABEL[origin]),
        ({ name, file, description }) => ({
          key: name,
          icon: "you",
          name: roleTitle(name),
          place: file ?? undefined,
          about: <Markdown text={description} inline links={false} />,
          onOpen: () => onRole(name),
        }),
      );
  }
}

function Line({ row, inventory }: { row: Row; inventory: Inventory }) {
  const body = (
    <>
      <Icon name={row.icon} />
      <span className="skill-text">
        <span className="skill-name">
          <strong>{row.name}</strong> {row.place !== undefined && <code>{row.place}</code>}
        </span>
        {row.about !== undefined && <span className="skill-about">{row.about}</span>}
        {row.warnings?.map((warning) => (
          <span key={warning} className="skill-warning">
            <Icon name="warning" size="sm" />
            {warning}
          </span>
        ))}
      </span>
      <span className="skill-readers">
        {row.off && <Badge tone="waiting">Off</Badge>}
        <Readers inventory={inventory} ids={row.readers ?? []} />
      </span>
    </>
  );
  return row.onOpen === undefined ? (
    <div className="skill-row">{body}</div>
  ) : (
    <button type="button" className="skill-row" onClick={row.onOpen}>
      {body}
    </button>
  );
}

const Readers = ({ inventory, ids }: { inventory: Inventory; ids: string[] }) =>
  ids.map((id) => <Badge key={id}>{harnessName(inventory.harnesses, id)}</Badge>);

/** A skill's page: its text, drawn. */
function SkillView({
  project,
  starts,
  skill,
  inventory,
  onBack,
}: {
  project: string;
  starts: number;
  skill: SkillRow;
  inventory: Inventory;
  onBack(): void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Again with each new listing: the file may have changed since.
  useEffect(() => {
    let current = true;
    const query = new URLSearchParams({ project, path: skill.path });
    window.openfleet.agentd.call("GET", `/api/inventory/skill?${query}`).then(
      (raw) => {
        if (!current) return;
        setText((raw as { text: string }).text);
        setError(null);
      },
      (failure) => current && setError(problem(failure)),
    );
    return () => {
      current = false;
    };
  }, [project, starts, skill]);
  return (
    <article className="skill-page" aria-label={skill.name}>
      <header>
        <button type="button" className="back" aria-label="All skills" onClick={onBack}>
          Skills ›
        </button>
        <h3>{skill.name}</h3>
        <code title={skill.file}>{skill.file}</code>
        <Readers inventory={inventory} ids={skill.harnesses} />
        <Button onClick={() => void navigator.clipboard?.writeText(skill.path)}>Copy path</Button>
      </header>
      <div className="skill-said" tabIndex={0} aria-busy={text === null && error === null}>
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {text !== null && <Markdown text={text} file />}
      </div>
    </article>
  );
}
