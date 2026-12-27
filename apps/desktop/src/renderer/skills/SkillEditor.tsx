// A skill being edited (docs/design/ 38): its name and description as fields, and its text either
// as it will look or as Markdown. What it writes stays plain Markdown in the skill's own file.

import { lazy, Suspense, useState, type ReactNode } from "react";

import { Button } from "../design/Button";
import { Field } from "../design/Field";
import { Segmented } from "../design/Segmented";
import type { SkillText } from "./inventory";
import { putBack } from "./putBack";

const Writing = lazy(() => import("./Writing"));

type Mode = "writing" | "markdown";

export interface Edit {
  name: string;
  description: string;
  /** In the mode it is in: the writing editor's own Markdown, or yours. */
  text: string;
  /** What the writing editor opened with, whose untouched blocks it keeps. */
  base: string;
  mode: Mode;
  /** Of the file it was opened from; null for a new skill. */
  version: string | null;
}

export const BLANK: Edit = {
  ...{ name: "", description: "", text: "", base: "", mode: "writing", version: null },
};

export const editOf = ({ name, description, text, version }: SkillText): Edit => ({
  ...{ name, description, text, base: text, mode: "writing", version },
});

/** The Markdown to save. */
export const textOf = ({ mode, base, text }: Edit) => (mode === "writing" ? putBack(base, text) : text);

const FIELDS = ["name", "description"] as const;

export function SkillEditor({
  title,
  file,
  readers,
  edit,
  error,
  saving,
  onEdit,
  onSave,
  onCancel,
  onBack,
}: {
  title: string;
  /** null: a new skill. */
  file: string | null;
  readers: ReactNode;
  edit: Edit;
  /** Why it was not saved: `name: …` is about that field. */
  error: string | null;
  saving: boolean;
  onEdit(change: Partial<Edit>): void;
  onSave(edit: Edit): void;
  onCancel(): void;
  onBack(): void;
}) {
  /** The writing editor would lose a part of the text. */
  const [unfit, setUnfit] = useState(false);
  const about = FIELDS.find((field) => error?.startsWith(`${field}: `));
  const errorOf = (field: (typeof FIELDS)[number]) =>
    about === field && error !== null ? error.slice(field.length + 2) : null;
  const general = unfit
    ? "Writing can’t show everything in this text, so it is open as Markdown."
    : about === undefined
      ? error
      : null;

  function switchTo(mode: Mode) {
    if (mode === edit.mode) return;
    setUnfit(false);
    const text = textOf(edit);
    onEdit({ mode, text, base: text });
  }

  return (
    <form
      className="skill-page"
      aria-label={title}
      onSubmit={(event) => {
        event.preventDefault();
        onSave(edit);
      }}
    >
      <header>
        <button type="button" className="back" aria-label="All skills" onClick={onBack}>
          Skills ›
        </button>
        <h3>{title}</h3>
        {file !== null && <code title={file}>{file}</code>}
        {readers}
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={saving}>
          Save
        </Button>
      </header>
      <div className="skill-edit" inert={saving}>
        {general !== null && (
          <p className="error" role="alert">
            {general}
          </p>
        )}
        <div className="skill-fields">
          <Field label="Name" error={errorOf("name")}>
            <input
              autoFocus={file === null}
              spellCheck={false}
              value={edit.name}
              onChange={(event) => onEdit({ name: event.target.value })}
            />
          </Field>
          <Field label="Description" error={errorOf("description")}>
            <input
              value={edit.description}
              onChange={(event) => onEdit({ description: event.target.value })}
            />
          </Field>
        </div>
        <div className="skill-box">
          <Segmented
            label="Edit as"
            options={[
              ["writing", "Writing"],
              ["markdown", "Markdown"],
            ]}
            value={edit.mode}
            onChange={switchTo}
          />
          {edit.mode === "markdown" ? (
            <textarea
              aria-label="Markdown"
              spellCheck={false}
              value={edit.text}
              onChange={(event) => onEdit({ text: event.target.value })}
            />
          ) : (
            <Suspense fallback={<div aria-busy="true" />}>
              <Writing
                text={edit.text}
                onChange={(text) => onEdit({ text })}
                onUnfit={(text) => {
                  setUnfit(true);
                  onEdit({ mode: "markdown", text });
                }}
              />
            </Suspense>
          )}
        </div>
      </div>
    </form>
  );
}
