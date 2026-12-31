// The command palette (⌘K): one box over chats, files, commands, workflows and memory. The
// keyboard stays in the box: the arrows move in the list, Enter opens, ⌘Enter opens beside,
// Escape closes. `role="dialog"` also takes the preview's native page off the window.

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";

import { Icon } from "../design/Icon";
import { shortcut } from "./keys";
import { search, type Item } from "./search";
import type { AgentView } from "../tasks/state";
import { useItems, type OpenFiles } from "./useItems";

export function Palette({
  project,
  folder = true,
  commands,
  agents,
  open,
  onOpen,
  onClose,
}: {
  /** The folder's project in agentd; null until the service has said. */
  project: string | null;
  /** False in a window without a folder: only the commands are there. */
  folder?: boolean;
  commands: readonly Item[];
  /** The project's agents, for who works in a chat and who changed a file. */
  agents?: readonly AgentView[];
  open?: OpenFiles | null;
  /** Called after the palette has closed. `beside` is never set for a command. */
  onOpen(item: Item, beside: boolean): void;
  onClose(): void;
}) {
  const { items, notes, reading } = useItems(project, folder, agents, open);
  const [query, setQuery] = useState("");
  // By key, so what is picked stays picked while more is read; null: the first.
  const [picked, setPicked] = useState<string | null>(null);
  // Tab stays in the box, and asks where the focus is: the box then shows it with a ring, too.
  const [ringed, setRinged] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  // Read while rendering: the box takes the focus next.
  const [opener] = useState(() => document.activeElement);

  // Layout effects, so that the focus is back before what is opened takes it.
  useLayoutEffect(() => {
    input.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [opener]);

  const all = useMemo(() => [...commands, ...items], [commands, items]);
  const groups = useMemo(() => search(all, query), [all, query]);
  const shown = groups.flatMap((group) => group.items);
  const at = Math.max(0, shown.findIndex((item) => item.key === picked));
  const active = shown.at(at);
  const optionId = (item: Item) => `${id}-${shown.indexOf(item)}`;

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [active?.key]);

  function onKeyDown(event: KeyboardEvent) {
    // Enter and Escape are the input method's while it composes a word.
    if (event.nativeEvent.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined) {
      if (shown.length > 0) setPicked(shown[(at + step + shown.length) % shown.length].key);
    } else if (event.key === "Enter") {
      if (active) onOpen(active, event.metaKey || event.ctrlKey);
    } else if (event.key === "Escape") {
      onClose();
    } else if (event.key === "Tab") {
      setRinged(true);
    } else {
      return; // typed into the box
    }
    event.preventDefault();
  }

  return (
    <div
      className="ui-overlay palette-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
        // A click in the list leaves the keyboard in the box.
        if (event.target !== input.current) event.preventDefault();
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={onKeyDown}
      >
        <div className="palette-box" data-ringed={ringed || undefined}>
          <Icon name="search" />
          <input
            ref={input}
            role="combobox"
            aria-label="Search chats, files, commands, workflows and memory"
            aria-expanded={shown.length > 0}
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={active && optionId(active)}
            placeholder="Search chats, files and commands"
            spellCheck={false}
            autoComplete="off"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPicked(null);
            }}
          />
          <kbd aria-hidden>esc</kbd>
        </div>
        <div
          className="palette-list"
          role="listbox"
          id={`${id}-list`}
          aria-label="Results"
          ref={list}
        >
          {groups.map(({ group, items: found }) => (
            <div key={group} role="group" aria-labelledby={`${id}-${group}`}>
              <div className="palette-group" id={`${id}-${group}`}>
                {group}
              </div>
              {found.map((item) => (
                <div
                  key={item.key}
                  id={optionId(item)}
                  className="palette-item"
                  role="option"
                  aria-selected={item === active}
                  onClick={(event) => onOpen(item, event.metaKey || event.ctrlKey)}
                >
                  <Icon name={item.icon} />
                  <span className="palette-title">{item.title}</span>
                  {item.detail && <span className="palette-detail">{item.detail}</span>}
                  <span className="palette-does">{item.keys}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="palette-notes" role="status">
          {shown.length === 0 && (
            <p>
              {reading
                ? "Reading…"
                : "Nothing found. Try fewer letters, or type > to see every command."}
            </p>
          )}
          {notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
        <div className="palette-keys">
          <span>↑↓ move</span>
          <span>↵ open</span>
          {active && active.action.kind !== "command" && <span>{shortcut("↵")} open beside</span>}
          <span className="palette-prefix">Type &gt; for commands</span>
        </div>
      </div>
    </div>
  );
}
