// One choice of a few, side by side: a group of buttons of which one is pressed.

export function Segmented<T extends string | number>({
  label,
  options,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  options: readonly (readonly [value: T, text: string])[];
  /** The choice made; null when it is none of them. */
  value: T | null;
  onChange(value: T): void;
  disabled?: boolean;
}) {
  return (
    <div className="ui-segmented" role="group" aria-label={label}>
      {options.map(([option, text]) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === value}
          disabled={disabled}
          onClick={() => onChange(option)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
