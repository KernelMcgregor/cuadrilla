// Workflows › Skills and tools (docs/design/ 48): what shapes the folder's agents, a kind at a time:
// skills with what to watch for, instructions, built-in tools, MCP servers, hooks and roles. A row
// opens beside the list (Details.tsx). The project's own skills open in an editor from there
// (SkillEditor.tsx), and any other can be copied into the project. The rest is only read.

import { useLayoutEffect, useRef, useState } from "react";

import { problem } from "../chats/api";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Empty } from "../design/Empty";
import { Icon } from "../design/Icon";
import { Rows } from "../design/List";
import { slideAway } from "../design/motion";
import { Tab, Tabs } from "../design/Tabs";
import { useDraft } from "../layout/drafts";
import { PAGES, type PageProps } from "../workflows/Side";
import { FactDetails, Head, InstructionDetails, postSkill, SkillDetails } from "./Details";
import { entriesOf, groupsOf, type Entry, type Kind } from "./entries";
import { useInventory, type Problem } from "./inventory";
import { BLANK, editOf, SkillEditor, textOf, type Edit } from "./SkillEditor";

/** The skill being made, which has no file yet: no path is so. */
const NEW = "+";

const KINDS: readonly {
  id: Kind;
  title: string;
  /** What its rows are, in a line. */
  many: string;
  /** What stands where a picked one opens. */
  pick: string;
  none: string;
}[] = [
  {
    ...{ id: "skills", title: "Skills", many: "skills", pick: "Pick a skill to read it here." },
    none: "Skills your agents can read show here.",
  },
  {
    ...{ id: "instructions", title: "Instructions", many: "instructions" },
    pick: "Pick a file to read it here.",
    none: "Files like AGENTS.md and CLAUDE.md show here.",
  },
  {
    ...{ id: "tools", title: "Tools", many: "tools", pick: "Pick a tool to see what it does." },
    none: "What each agent program can do by itself shows here.",
  },
  {
    ...{ id: "mcp_servers", title: "MCP servers", many: "MCP servers" },
    pick: "Pick a server to see what it gives your agents.",
    none: "Servers that give your agents more tools show here.",
  },
  {
    ...{ id: "hooks", title: "Hooks", many: "hooks", pick: "Pick a hook to see when it runs, and what." },
    none: "Commands that run as an agent works show here.",
  },
  {
    ...{ id: "roles", title: "Roles", many: "roles", pick: "Pick a role to see what it is for." },
    none: "Roles your agents can take show here.",
  },
];

/** The kind a file that can't be read would be of. */
const kindsOf = ({ file }: Problem): Kind[] =>
  file === null ? ["roles"] : file.endsWith("/SKILL.md") ? ["skills"] : ["mcp_servers", "hooks"];

export function SkillsPage({
  project,
  starts,
  page,
  onPage,
  onRole,
}: PageProps & { project: string; starts: number; onRole(name: string): void }) {
  const { inventory, error, read } = useInventory(project, starts);
  const [kind, setKind] = useDraft<Kind>("skills:kind", "skills");
  /** The key of the entry that is open: a skill's is its path. */
  const [open, setOpen] = useDraft<string | null>("skills:open", null);
  /** What you wrote and did not save, by the skill's path. */
  const [edits, setEdits] = useDraft<Record<string, Edit>>("skills:edits", {});
  const [failure, setFailure] = useState<{ of: string; said: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  /** The row to go back to, once the details have closed. */
  const left = useRef<string | null>(null);

  const { title, many, pick, none } = KINDS.find(({ id }) => id === kind)!;
  const entry =
    inventory === null || open === null
      ? null
      : (entriesOf(kind, inventory).find(({ key }) => key === open) ?? null);
  const edit = open !== null && (open === NEW || entry?.skill) ? edits[open] : undefined;
  const shows = entry !== null || edit !== undefined;

  useLayoutEffect(() => {
    if (shows) {
      // Where there is no room for both, the details are over the list, and the row picked is gone.
      if (list.current && getComputedStyle(list.current).display === "none") pane.current?.focus();
    } else if (left.current !== null) {
      const rows = list.current?.querySelectorAll<HTMLElement>("[data-key]") ?? [];
      [...rows].find((row) => row.dataset.key === left.current)?.focus();
      left.current = null;
    }
  }, [shows]);

  const put = (key: string, next: Edit | null) =>
    setEdits(({ [key]: _, ...others }) => (next === null ? others : { ...others, [key]: next }));

  function close() {
    if (pane.current) slideAway(pane.current);
    left.current = open;
    setOpen(null);
  }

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

  const needle = search.trim().toLowerCase();
  const groups = inventory === null ? [] : groupsOf(kind, inventory, needle);
  const problems = inventory?.problems.filter((each) => kindsOf(each).includes(kind)) ?? [];
  const count = inventory?.[kind].length ?? 0;

  function details() {
    if (inventory === null || open === null) return null;
    if (edit !== undefined) {
      const name = entry?.name ?? "New skill";
      return (
        <SkillEditor
          key={open}
          title={name}
          isNew={open === NEW}
          head={(actions) => (
            <Head title={name} entry={entry} inventory={inventory} onBack={close}>
              {actions}
            </Head>
          )}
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
            setFailure(null);
            if (open === NEW) close();
            put(open, null);
          }}
        />
      );
    }
    if (entry === null) return null;
    const shared = { entry, inventory, onBack: close };
    if (entry.skill !== undefined) {
      const { skill } = entry;
      return (
        <SkillDetails
          key={open}
          {...{ ...shared, project, starts, skill }}
          onEdit={(said) => put(skill.path, editOf(said))}
          onCopied={async (path) => {
            await read();
            setOpen(path);
          }}
        />
      );
    }
    const row = kind === "instructions" && inventory.instructions.find(({ path }) => path === entry.path);
    return row ? (
      <InstructionDetails key={open} {...{ ...shared, project, starts, row }} />
    ) : (
      <FactDetails key={open} {...shared} onRole={onRole} />
    );
  }

  return (
    <section
      className="workflows-main"
      aria-label="Skills and tools"
      onKeyDown={(event) => {
        // What you are writing is not closed by a key that also closes the editor's own menus.
        if (event.key !== "Escape" || event.defaultPrevented || !shows || edit !== undefined) return;
        event.preventDefault();
        close();
      }}
    >
      <header className="skills-head">
        <div>
          <h2 id="view-workflows">Workflows</h2>
          {kind === "skills" && inventory !== null && (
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
      <ul className="skills-kinds" aria-label="Kinds">
        {KINDS.map(({ id, title }) => (
          <li key={id}>
            <button
              type="button"
              aria-current={id === kind ? "true" : undefined}
              onClick={() => {
                if (id === kind) return;
                setKind(id);
                setOpen(null);
                setSearch("");
              }}
            >
              {title}
              {inventory !== null && <span> {inventory[id].length}</span>}
            </button>
          </li>
        ))}
      </ul>
      {inventory === null ? (
        error === null ? (
          <div className="skills-panes" aria-busy="true">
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
      ) : count === 0 && problems.length === 0 && error === null && !shows ? (
        <Empty icon="workflows">{none}</Empty>
      ) : (
        <div className="skills-panes">
          <div className="skills-list" ref={list}>
            <label className="skills-filter">
              <Icon name="search" size="sm" />
              <input
                type="search"
                aria-label={`Filter ${many}`}
                placeholder={count > 1 ? `Filter ${count} ${many}` : `Filter ${many}`}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || search === "") return;
                  event.preventDefault();
                  setSearch("");
                }}
              />
            </label>
            {/* In the tab order, to scroll it when it holds nothing to press. */}
            <div className="skills-rows" tabIndex={groups.length === 0 ? 0 : undefined}>
              {error !== null && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              {groups.map(([group, rows]) => (
                <section key={group} aria-label={`${title}: ${group}`}>
                  <h3>
                    {group} · {rows.length}
                  </h3>
                  <Rows>
                    {rows.map((row) => (
                      <li key={row.key}>
                        <Line entry={row} open={row.key === open} onOpen={() => setOpen(row.key)} />
                      </li>
                    ))}
                  </Rows>
                </section>
              ))}
              {groups.length === 0 && needle !== "" && (
                <p className="skills-none">Nothing here has “{search.trim()}”.</p>
              )}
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
          </div>
          {shows ? (
            // It takes the focus of a click in it, so that Escape reaches the page.
            <div className="details-pane" ref={pane} tabIndex={-1}>
              {details()}
            </div>
          ) : (
            <p className="skills-pick">{pick}</p>
          )}
        </div>
      )}
    </section>
  );
}

function Line({ entry, open, onOpen }: { entry: Entry; open: boolean; onOpen(): void }) {
  const warning = entry.warnings.join("\n");
  return (
    <button
      type="button"
      className="skill-row"
      data-key={entry.key}
      title={entry.file ?? undefined}
      aria-current={open ? "true" : undefined}
      onClick={onOpen}
    >
      <span className="skill-name">
        <strong>{entry.name}</strong>
        {warning !== "" && (
          <span className="skill-warned" role="img" aria-label={warning} title={warning}>
            <Icon name="warning" size="sm" />
          </span>
        )}
        {entry.off && <Badge tone="waiting">Off</Badge>}
      </span>
      <span className="skill-about">{entry.about}</span>
    </button>
  );
}
