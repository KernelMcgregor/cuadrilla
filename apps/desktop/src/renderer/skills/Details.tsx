// The picked row of the Skills and tools page, beside its list (docs/design/ 48): what it is, where
// it comes from and who reads it, then its text or its facts.

import { useEffect, useState, type ReactNode } from "react";

import { problem } from "../chats/api";
import { Badge } from "../design/Badge";
import { Button, IconButton } from "../design/Button";
import { Icon } from "../design/Icon";
import { Markdown } from "../design/Markdown";
import type { Entry } from "./entries";
import { harnessName, type Inventory, type SkillRow, type SkillText } from "./inventory";

/** The entry's name, badges, actions and file, over its details or its editor. */
export function Head({
  title,
  entry,
  inventory,
  onBack,
  children,
}: {
  title: string;
  /** null: a new skill, which is nowhere yet. */
  entry: Entry | null;
  inventory: Inventory;
  onBack(): void;
  /** Its actions. */
  children?: ReactNode;
}) {
  return (
    <>
      <header>
        <IconButton icon="back" label="Back" onClick={onBack} />
        <h3>{title}</h3>
        {entry !== null && (
          <span className="skill-badges">
            <span className="ui-badge" data-own={entry.own}>
              {entry.source}
            </span>
            {entry.off && <Badge tone="waiting">Off</Badge>}
            {entry.readers.map((id) => (
              <Badge key={id}>{harnessName(inventory.harnesses, id)}</Badge>
            ))}
          </span>
        )}
        {children}
      </header>
      {entry !== null && entry.file !== null && (
        <p className="skill-file">
          <code title={entry.file}>{entry.file}</code>
        </p>
      )}
    </>
  );
}

const CopyPath = ({ path }: { path: string }) => (
  <Button onClick={() => void navigator.clipboard?.writeText(path)}>Copy path</Button>
);

/** What a file holds, from the service; read again with each new `row`, as the file may have
 *  changed since the last listing. */
function useSaid<Said>(what: string, project: string, row: { path: string | null }, starts: number) {
  const [said, setSaid] = useState<Said | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    const query = new URLSearchParams({ project, path: row.path ?? "" });
    window.openfleet.agentd.call("GET", `/api/inventory/${what}?${query}`).then(
      (raw) => {
        if (!current) return;
        setSaid(raw as Said);
        setError(null);
      },
      (failure) => current && setError(problem(failure)),
    );
    return () => {
      current = false;
    };
  }, [what, project, starts, row]);
  return { said, error, setError };
}

const Failure = ({ error }: { error: string | null }) =>
  error !== null && (
    <p className="error" role="alert">
      {error}
    </p>
  );

const LOCKED =
  "This skill holds a token, which is left out here, so change it in a text editor.";

/** Writes a skill, and returns where it is. */
export async function postSkill(
  action: "save" | "copy",
  body: Record<string, unknown>,
): Promise<string> {
  const reply = await window.openfleet.agentd.call("POST", `/api/inventory/skill/${action}`, body);
  return (reply as { path: string }).path;
}

const plain = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A text without the title it opens with, when that is the name over it already. A plugin's skill
 *  is named `plugin:name`. */
export function untitled(text: string, name: string): string {
  const [line, title] = /^\s*#[ \t]+(.+)(?:\n|$)/.exec(text) ?? [];
  return line !== undefined && plain(title) === plain(name.replace(/^.*:/, ""))
    ? text.slice(line.length)
    : text;
}

/** A skill's text, drawn. */
export function SkillDetails({
  project,
  starts,
  entry,
  skill,
  inventory,
  onBack,
  onEdit,
  onCopied,
}: {
  project: string;
  starts: number;
  entry: Entry;
  skill: SkillRow;
  inventory: Inventory;
  onBack(): void;
  onEdit(said: SkillText): void;
  onCopied(path: string): Promise<void>;
}) {
  const { said, error, setError } = useSaid<SkillText>("skill", project, skill, starts);
  const [copying, setCopying] = useState(false);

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
      <Head title={skill.name} entry={entry} inventory={inventory} onBack={onBack}>
        <CopyPath path={skill.path} />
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
          // A capability's comes and goes with it.
          !["repo", "app"].includes(skill.source.kind) && (
            <Button variant="primary" disabled={copying} onClick={() => void copy()}>
              Copy to this project
            </Button>
          )
        )}
      </Head>
      <div className="skill-said" data-scrolls tabIndex={0} aria-busy={said === null && error === null}>
        <Failure error={error} />
        {entry.warnings.map((warning) => (
          <p key={warning} className="skill-warning">
            <Icon name="warning" size="sm" />
            {warning}
          </p>
        ))}
        {said !== null && <Markdown text={untitled(said.text, skill.name)} file />}
      </div>
    </article>
  );
}

/** Frontmatter, such as the files a rule is for, as the code it is. */
const asCode = (text: string) =>
  text.replace(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/, "```yaml\n$1\n```\n");

/** An instruction file's text, drawn. */
export function InstructionDetails({
  project,
  starts,
  entry,
  row,
  inventory,
  onBack,
}: {
  project: string;
  starts: number;
  entry: Entry;
  row: { path: string | null };
  inventory: Inventory;
  onBack(): void;
}) {
  const { said, error } = useSaid<{ text: string }>("instruction", project, row, starts);
  return (
    <article className="skill-page" aria-label={entry.name}>
      <Head title={entry.name} entry={entry} inventory={inventory} onBack={onBack}>
        {row.path !== null && <CopyPath path={row.path} />}
      </Head>
      <div className="skill-said" data-scrolls tabIndex={0} aria-busy={said === null && error === null}>
        <Failure error={error} />
        {said !== null && <Markdown text={asCode(said.text)} file />}
      </div>
    </article>
  );
}

/** What a tool, an MCP server, a hook or a role does, and its facts. */
export function FactDetails({
  entry,
  inventory,
  onBack,
  onRole,
}: {
  entry: Entry;
  inventory: Inventory;
  onBack(): void;
  onRole(name: string): void;
}) {
  const { path, role } = entry;
  return (
    <article className="skill-page" aria-label={entry.name}>
      <Head title={entry.name} entry={entry} inventory={inventory} onBack={onBack}>
        {path !== null && <CopyPath path={path} />}
        {role !== undefined && (
          <Button variant="primary" onClick={() => onRole(role)}>
            Open in Roles
          </Button>
        )}
      </Head>
      <div className="skill-said" data-scrolls tabIndex={0}>
        {!entry.told && <p className="skill-does">{entry.about}</p>}
        {entry.facts.length > 0 && (
          <dl className="skill-facts">
            {entry.facts.map(([name, says]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{says}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </article>
  );
}
