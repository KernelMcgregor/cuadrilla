// Workflows › Skills and tools (docs/design/ 36 and 37): what shapes the folder's agents, a kind at
// a time: skills with who reads them and what to watch for, instructions, built-in tools, MCP
// servers, hooks and roles. A skill opens as a page; the project's own open in an editor from there
// (SkillEditor.tsx), and any other can be copied into the project. The rest is only read.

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
  type SkillText,
} from "./inventory";
import { BLANK, editOf, SkillEditor, textOf, type Edit } from "./SkillEditor";

/** The skill being made, which has no file yet: no path is so. */
const NEW = "+";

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
  /** What you wrote and did not save, by the skill's path. */
  const [edits, setEdits] = useDraft<Record<string, Edit>>("skills:edits", {});
  const [failure, setFailure] = useState<{ of: string; said: string } | null>(null);
  const [saving, setSaving] = useState(false);
  /** null: the search is closed. */
  const [search, setSearch] = useState<string | null>(null);
  const [, title, searchLabel, none] = KINDS.find(([id]) => id === kind)!;
  const skill = inventory?.skills.find((each) => each.path === open) ?? null;

  const edit = open !== null && (open === NEW || skill !== null) ? edits[open] : undefined;
  const listShows = skill === null && edit === undefined;

  const put = (key: string, next: Edit | null) =>
    setEdits(({ [key]: _, ...others }) => (next === null ? others : { ...others, [key]: next }));

  async function save(key: string, edit: Edit) {
    setSaving(true);
    setFailure(null);
    try {
      const { name, description, version } = edit;
      const path = await postSkill("save", {
        ...{ project, path: key === NEW ? null : key },
        ...{ name, description, text: textOf(edit), version },
      });
      // Read first, so that the skill is there when its draft goes.
      await read();
      setOpen((now) => (now === key ? path : now));
      put(key, null);
    } catch (failure) {
      setFailure({ of: key, said: problem(failure) });
    } finally {
      setSaving(false);
    }
  }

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
            {listShows &&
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
            {listShows && kind === "skills" && inventory !== null && (
              <Button
                variant="primary"
                onClick={() => {
                  if (edits[NEW] === undefined) put(NEW, BLANK);
                  setOpen(NEW);
                }}
              >
                <Icon name="add" size="sm" />
                New skill
              </Button>
            )}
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
        ) : edit !== undefined && open !== null ? (
          <SkillEditor
            key={open}
            title={skill?.name ?? "New skill"}
            file={skill?.file ?? null}
            readers={<Readers inventory={inventory} ids={skill?.harnesses ?? []} />}
            edit={edit}
            error={failure?.of === open ? failure.said : null}
            saving={saving}
            onEdit={(change) =>
              setEdits((now) =>
                now[open] === undefined ? now : { ...now, [open]: { ...now[open], ...change } },
              )
            }
            onSave={(edit) => void save(open, edit)}
            onCancel={() => {
              put(open, null);
              setFailure(null);
              if (open === NEW) setOpen(null);
            }}
            onBack={() => setOpen(null)}
          />
        ) : skill !== null ? (
          <SkillView
            key={skill.path}
            project={project}
            starts={starts}
            skill={skill}
            inventory={inventory}
            onBack={() => setOpen(null)}
            onEdit={(said) => put(skill.path, editOf(said))}
            onCopied={async (path) => {
              await read();
              setOpen(path);
            }}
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

const LOCKED =
  "This skill holds a token, which is left out here, so change it in a text editor.";

/** Writes a skill, and returns where it is. */
async function postSkill(action: "save" | "copy", body: Record<string, unknown>): Promise<string> {
  const reply = await window.openfleet.agentd.call("POST", `/api/inventory/skill/${action}`, body);
  return (reply as { path: string }).path;
}

/** A skill's page: its text, drawn. */
function SkillView({
  project,
  starts,
  skill,
  inventory,
  onBack,
  onEdit,
  onCopied,
}: {
  project: string;
  starts: number;
  skill: SkillRow;
  inventory: Inventory;
  onBack(): void;
  onEdit(said: SkillText): void;
  onCopied(path: string): Promise<void>;
}) {
  const [said, setSaid] = useState<SkillText | null>(null);
  const [copying, setCopying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Again with each new listing: the file may have changed since.
  useEffect(() => {
    let current = true;
    const query = new URLSearchParams({ project, path: skill.path });
    window.openfleet.agentd.call("GET", `/api/inventory/skill?${query}`).then(
      (raw) => {
        if (!current) return;
        setSaid(raw as SkillText);
        setError(null);
      },
      (failure) => current && setError(problem(failure)),
    );
    return () => {
      current = false;
    };
  }, [project, starts, skill]);

  async function copy() {
    setCopying(true);
    try {
      await onCopied(await postSkill("copy", { project, path: skill.path }));
    } catch (failure) {
      // It says what is wrong with the name, which has no field here.
      setError(problem(failure).replace(/^name: /, ""));
    } finally {
      setCopying(false);
    }
  }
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
        {skill.editable ? (
          <Button
            variant="primary"
            disabled={said === null}
            onClick={() => {
              if (said === null) return;
              if (said.locked) setError(LOCKED);
              else onEdit(said);
            }}
          >
            Edit
          </Button>
        ) : (
          skill.source.kind !== "repo" && (
            <Button variant="primary" disabled={copying} onClick={() => void copy()}>
              Copy to this project
            </Button>
          )
        )}
      </header>
      <div className="skill-said" tabIndex={0} aria-busy={said === null && error === null}>
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {said !== null && <Markdown text={said.text} file />}
      </div>
    </article>
  );
}
