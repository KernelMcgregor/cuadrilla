// A text box with its microphone button, for a form that has several.

import { useDictated, useTellDictating } from "./useDictated";
import { Dictation } from "./Dictation";

export function DictatedBox({
  label,
  rows,
  value,
  placeholder,
  locked = false,
  onChange,
  onDictating,
}: {
  label: string;
  rows: number;
  value: string;
  placeholder?: string;
  /** It can't be changed, by hand or by voice. */
  locked?: boolean;
  onChange(text: string): void;
  /** From `useBoxesDictated`. */
  onDictating(active: boolean): void;
}) {
  const dictated = useDictated();
  useTellDictating(dictated.dictating, onDictating);
  return (
    <span className="dictated-box">
      <textarea
        aria-label={label}
        rows={rows}
        ref={dictated.box}
        value={value}
        readOnly={locked || dictated.writing}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
      {!locked && <Dictation value={value} onChange={onChange} {...dictated.mic} />}
    </span>
  );
}
