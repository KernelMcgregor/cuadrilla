// A role's Tools and skills, one line of text (`Read, Edit · skills: a11y-review`), with the
// folder's skills under it as you type: the list and the search of the Skills and tools page
// (skills/inventory.ts), less what the service can't hand to an agent.

import { useId, useState } from "react";

import { placeOf, skillMatches, type SkillRow } from "../skills/inventory";
import { readTools, toolsText } from "./roles";

/** How many skills show at once. */
const MOST = 8;

/** The skills that go on from what is written, and the text with one of them picked. */
export function offered(
  text: string,
  skills: readonly SkillRow[],
): { found: SkillRow[]; pick(name: string): string } {
  const inSkills = /\bskills\s*:/i.test(text);
  const typed = /[^,:·]*$/.exec(text)![0].trim();
  const { tools, skills: named } = readTools(text);
  // The last item is the one being written.
  const kept = typed === "" ? named : inSkills ? named.slice(0, -1) : named;
  const keptTools = typed === "" || inSkills ? tools : tools.slice(0, -1);
  const names = new Set<string>(kept);
  const found = skills.filter((skill) => {
    if (!skill.routable || names.has(skill.name) || skill.name === typed) return false;
    if (typed === "" ? !inSkills : !skillMatches(skill, typed.toLowerCase())) return false;
    names.add(skill.name); // one of a name: the service picks which
    return true;
  });
  return {
    found: found.slice(0, MOST),
    pick: (name) => toolsText(keptTools, [...kept, name]),
  };
}

export function SkillPicker({
  value,
  skills,
  onChange,
  ...field
}: {
  value: string;
  skills: readonly SkillRow[];
  onChange(value: string): void;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(-1);
  const { found, pick } = offered(value, skills);
  const shown = open && found.length > 0;
  const active = shown ? Math.min(at, found.length - 1) : -1;
  const take = (skill: SkillRow) => {
    onChange(pick(skill.name));
    setOpen(false);
    setAt(-1);
  };
  return (
    <span className="skill-picker">
      <input
        {...field}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={shown}
        aria-controls={shown ? id : undefined}
        aria-activedescendant={active < 0 ? undefined : `${id}-${active}`}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
          // Only at the end: what is offered goes there.
          setOpen(event.target.selectionStart === event.target.value.length);
          setAt(-1);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            if (found.length === 0) return;
            event.preventDefault();
            setOpen(true);
            const step = event.key === "ArrowDown" ? 1 : -1;
            setAt(active < 0 ? (step > 0 ? 0 : found.length - 1) : (active + step + found.length) % found.length);
          } else if (event.key === "Enter" && active >= 0) {
            event.preventDefault();
            take(found[active]);
          } else if (event.key === "Escape" && shown) {
            event.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {shown && (
        <span id={id} role="listbox" aria-label="Skills" className="skill-options">
          {found.map((skill, n) => (
            <span
              key={skill.path}
              id={`${id}-${n}`}
              role="option"
              aria-selected={n === active}
              // Before the field loses the focus, which closes the list.
              onMouseDown={(event) => {
                event.preventDefault();
                take(skill);
              }}
            >
              <strong>{skill.name}</strong> <code>{placeOf(skill)}</code>
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
