// The composer's one settings button (screen 25): what the chat runs with, in a few words, over a
// small panel with a row each for the profile (screen 39), the model, the effort, the workflow and
// the branch. In an open chat it has the profile and the model, and opens upwards. A row with
// more to choose from opens its list in the same panel; picking, or Back, returns to the rows.
// Escape goes back a step, then closes; a click or the focus elsewhere closes it.

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { Button, IconButton } from "../design/Button";
import { Icon } from "../design/Icon";
import { Segmented } from "../design/Segmented";
import { wordOf } from "../design/glossary";
import { useTerm } from "../design/Term";

export interface Option {
  key: string;
  text: string;
  chosen: boolean;
  pick(): void;
}

/** A row that opens a list. */
export interface Choice {
  label: string;
  /** What is chosen now, and a quieter word beside it (the model's program). */
  value: string;
  note?: string;
  /** The options, under their group's name when there are several groups. */
  groups: { title: string; options: Option[] }[];
  /** Why the options could not be read. */
  error?: string | null;
  /** An action under the options. */
  more?: { text: string; run(): void };
}

export interface EffortChoice {
  options: readonly (readonly [value: string, text: string])[];
  value: string | null;
  onChange(value: string): void;
}

/** The room kept under the panel, and the least height it takes. */
const MARGIN = 12;
const LEAST = 160;

export function ChatSettings({
  summary,
  profile,
  conflicts,
  model,
  effort,
  workflow,
  branch,
  picks,
  above = false,
  disabled = false,
}: {
  /** The button's text: "Opus 5.5 · High · Auto". */
  summary: string;
  profile: Choice | null;
  /** Under the profile's row: what the project's skills say otherwise (ChatConflicts). */
  conflicts?: ReactNode;
  model: Choice | null;
  effort?: EffortChoice | null;
  workflow?: Choice;
  branch?: Choice | null;
  /** Opens at the workflows, once for each one given. */
  picks?: object | null;
  /** The panel opens over the button, which has no icon: an open chat's composer. */
  above?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  /** The label of the row whose list shows. */
  const [listed, setListed] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  /** The row to focus when its list closes. */
  const from = useRef<string | null>(null);
  const list = [profile, model, workflow, branch].find((each) => each?.label === listed) ?? null;
  const shown = list?.label ?? null;

  const pickedFor = useRef<object | null>(null);
  useEffect(() => {
    if (!picks || disabled || workflow === undefined || pickedFor.current === picks) return;
    pickedFor.current = picks;
    setOpen(true);
    setListed(workflow.label);
    // Only when asked again, not when the workflow's words change.
  }, [picks, disabled]);

  // The focus moves with what shows: into the list, at what is chosen, and back to its row.
  useEffect(() => {
    if (!open) return;
    const at = panel.current;
    const target =
      shown !== null
        ? (at?.querySelector<HTMLElement>('[aria-checked="true"]') ??
          at?.querySelector<HTMLElement>("button"))
        : (at?.querySelector<HTMLElement>(`[data-row="${from.current}"]`) ??
          at?.querySelector<HTMLElement>("button"));
    target?.focus();
  }, [open, shown]);

  // A long list scrolls inside the panel, never the page.
  useLayoutEffect(() => {
    const at = panel.current;
    if (!open || at === null) return;
    const fit = () => {
      if (above) {
        const top = root.current?.getBoundingClientRect().top ?? 0;
        at.style.maxHeight = `${Math.max(LEAST, top - 2 * MARGIN)}px`;
        return;
      }
      const page = at.closest(".new-chat-screen")?.getBoundingClientRect();
      const room = (page?.bottom ?? window.innerHeight) - at.getBoundingClientRect().top - MARGIN;
      at.style.maxHeight = `${Math.max(LEAST, room)}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [open, above]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function close() {
    setOpen(false);
    setListed(null);
    from.current = null;
  }

  function show(label: string) {
    from.current = label;
    setListed(label);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (shown !== null) return setListed(null);
      close();
      root.current?.querySelector<HTMLElement>("button")?.focus();
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const items = [...(panel.current?.querySelectorAll<HTMLElement>("[data-step]") ?? [])];
    if (step === undefined || items.length === 0) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = at === -1 ? (step === 1 ? 0 : items.length - 1) : at + step;
    items[(next + items.length) % items.length].focus();
  }

  const row = (choice: Choice) => <Row choice={choice} onOpen={() => show(choice.label)} />;

  return (
    <div
      className="chat-settings"
      data-above={above}
      ref={root}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        // No related target: what had the focus went away with its list, or the window did.
        if (event.relatedTarget !== null && !event.currentTarget.contains(event.relatedTarget)) {
          close();
        }
      }}
    >
      <Button
        aria-label={`Runs with: ${summary}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {!above && <Icon name="settings" size="sm" />}
        <span className="chat-settings-summary">{summary}</span>
        <span className="caret" aria-hidden />
      </Button>
      {open && (
        <div className="chat-settings-panel" role="dialog" aria-label="Chat settings" ref={panel}>
          {list === null ? (
            <>
              {profile !== null && row(profile)}
              {profile !== null && conflicts}
              {model !== null && row(model)}
              {effort != null && (
                <div className="chat-settings-row">
                  <span className="chat-settings-label">Effort</span>
                  <Segmented label="Effort" {...effort} />
                </div>
              )}
              {workflow !== undefined && row(workflow)}
              {branch != null && row(branch)}
            </>
          ) : (
            <>
              <div className="chat-settings-head">
                <IconButton icon="back" label="Back" onClick={() => setListed(null)} />
                <span>{list.label}</span>
              </div>
              {list.error != null && (
                <p className="error" role="alert">
                  {list.error}
                </p>
              )}
              <div className="chat-settings-list" role="menu" aria-label={list.label}>
                {list.groups.map((group) => (
                  <div key={group.title} role="group" aria-label={group.title}>
                    {list.groups.length > 1 && (
                      <span className="chat-settings-group" aria-hidden>
                        {group.title}
                      </span>
                    )}
                    {group.options.map((option) => (
                      <button
                        key={option.key}
                        type="button"
                        className="ui-menu-item"
                        role="menuitemradio"
                        aria-checked={option.chosen}
                        data-step
                        onClick={() => {
                          option.pick();
                          setListed(null);
                        }}
                      >
                        <span>{option.text}</span>
                        {option.chosen && <Icon name="check" size="sm" />}
                      </button>
                    ))}
                  </div>
                ))}
                {list.more !== undefined && (
                  <button
                    type="button"
                    className="ui-menu-item chat-settings-more"
                    role="menuitem"
                    data-step
                    onClick={() => {
                      close();
                      list.more?.run();
                    }}
                  >
                    {list.more.text}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** A choice as it stands; it opens its list. */
function Row({ choice, onOpen }: { choice: Choice; onOpen(): void }) {
  const term = useTerm(wordOf(choice.label));
  return (
    <>
      <button
        {...term.props}
        type="button"
        className="chat-settings-row"
        data-row={choice.label}
        data-step
        onClick={onOpen}
      >
        <span className="chat-settings-label">{choice.label}</span>
        <span className="chat-settings-value">
          <span>{choice.value}</span>
          {choice.note !== undefined && <small>{choice.note}</small>}
        </span>
        <Icon name="collapsed" size="sm" />
      </button>
      {term.tip}
    </>
  );
}
