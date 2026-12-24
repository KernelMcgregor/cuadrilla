// New issue: in the list's header, the sources one can be written in; beside the list, the form
// with its title and description. The source keeps it, and the list then opens on it.

import { type FormEvent, useState } from "react";

import type { TrackersState } from "../../main/trackers";
import { sourceId } from "../../main/issueRules";
import { problem } from "../chats/api";
import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Field } from "../design/Field";
import { Icon } from "../design/Icon";
import { Menu } from "../design/Menu";
import { useDraft } from "../layout/drafts";
import { issueId, SOURCE_NAMES, sourceTitle } from "./issues";

type Source = TrackersState["sources"][number];

/** The button: a menu of the sources when there are several. */
export function NewIssueButton({
  sources,
  folder,
  onPick,
}: {
  sources: Source[];
  folder: string | undefined;
  onPick(source: Source): void;
}) {
  if (sources.length === 0) return null;
  const text = (
    <>
      <Icon name="add" size="sm" />
      New issue
    </>
  );
  if (sources.length === 1) return <Button onClick={() => onPick(sources[0]!)}>{text}</Button>;
  return (
    <Menu
      label="New issue"
      text={
        <>
          {text}
          <span className="opens" aria-hidden>
            ▾
          </span>
        </>
      }
      items={sources.map((source) => [sourceTitle(source, folder), () => onPick(source)])}
    />
  );
}

export function NewIssue({
  source,
  folder,
  onClose,
  onCreated,
}: {
  source: Source;
  folder: string | undefined;
  onClose(): void;
  /** `issueId` of the new one. */
  onCreated(id: string): void;
}) {
  // What you wrote stays while you look at another issue, or pick another source.
  const [title, setTitle] = useDraft("new-issue:title", "");
  const [body, setBody] = useDraft("new-issue:body", "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function clear() {
    setTitle("");
    setBody("");
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (title.trim() === "") return setError("An issue needs a title.");
    setBusy(true);
    setError(null);
    try {
      const { key } = await window.openfleet.issues.create(
        source.source,
        { title: title.trim(), ...(body.trim() !== "" && { body: body.trim() }) },
        source.repo,
      );
      clear();
      onCreated(issueId({ source: source.source, key, repo: source.repo }));
    } catch (failure) {
      setError(problem(failure));
      setBusy(false);
    }
  }

  return (
    <section className="issue-detail" aria-label="New issue">
      <header>
        <Badge data-source={source.source}>{SOURCE_NAMES[source.source]}</Badge>
        <span>{sourceTitle(source, folder).split(" · ").at(-1)}</span>
      </header>
      <h3>New issue</h3>
      <form
        key={sourceId(source)}
        className="new-issue"
        aria-label="New issue"
        onSubmit={(event) => void create(event)}
      >
        <Field label="Title">
          <input value={title} autoFocus onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field label="Description">
          <textarea rows={8} value={body} onChange={(event) => setBody(event.target.value)} />
        </Field>
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="issue-actions">
          <Button variant="primary" type="submit" disabled={busy}>
            Create issue
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              clear();
              onClose();
            }}
          >
            Cancel
          </Button>
        </div>
      </form>
    </section>
  );
}
