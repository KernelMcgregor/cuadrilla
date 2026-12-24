// The Appearance settings: theme, accent, density and text size. Each change shows at once, in
// every window, and is kept.

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

import { fromHue, hueOf, parseHex, SWATCHES } from "./accent";
import { changeAppearance, DENSITIES, TEXT_SIZES, THEMES, useAppearance } from "./appearance";
import { Segmented } from "./Segmented";

const named = <T extends string>(choices: readonly T[]) =>
  choices.map((choice) => [choice, choice[0].toUpperCase() + choice.slice(1)] as const);

export function AppearanceSettings() {
  const { theme, accent, density, textSize } = useAppearance();
  return (
    <div>
      <Setting title="Theme" about="System follows the computer">
        <Segmented
          label="Theme"
          options={named(THEMES)}
          value={theme}
          onChange={(theme) => changeAppearance({ theme })}
        />
      </Setting>
      <Setting title="Accent colour" about="Buttons, selection and focus. Adjusted so it reads.">
        <AccentPicker value={accent} onChange={(accent) => changeAppearance({ accent })} />
      </Setting>
      <Setting title="Density" about="Spacing in lists and chats">
        <Segmented
          label="Density"
          options={named(DENSITIES)}
          value={density}
          onChange={(density) => changeAppearance({ density })}
        />
      </Setting>
      <Setting title="Text size" about="Chat and panels">
        <Segmented
          label="Text size"
          options={TEXT_SIZES.map((size) => [size, String(size)] as const)}
          value={textSize}
          onChange={(textSize) => changeAppearance({ textSize })}
        />
      </Setting>
    </div>
  );
}

/** One row of a Settings section: what it is on the left, its control on the right. */
export function Setting({ title, about, children }: { title: string; about: string; children: ReactNode }) {
  return (
    <section className="ui-setting">
      <div>
        <h3>{title}</h3>
        <p>{about}</p>
      </div>
      {children}
    </section>
  );
}

/** Nine swatches, any hue, or a colour typed as hex. `value` is `#rrggbb`. */
export function AccentPicker({
  value,
  onChange,
}: {
  value: string;
  onChange(accent: string): void;
}) {
  // What is typed, which is not a colour until it is complete.
  const [typed, setTyped] = useState(value);
  useEffect(() => setTyped(value), [value]);

  return (
    <div className="ui-accent" role="group" aria-label="Accent colour">
      <div className="ui-swatches">
        {SWATCHES.map(([name, colour]) => (
          <button
            key={name}
            type="button"
            className="ui-swatch"
            aria-label={name}
            title={name}
            aria-pressed={colour === value}
            style={{ "--swatch": colour } as CSSProperties}
            onClick={() => onChange(colour)}
          />
        ))}
      </div>
      <div className="ui-hue">
        <label>
          Any hue
          <input
            type="range"
            min={0}
            max={359}
            value={hueOf(value)}
            onChange={(event) => onChange(fromHue(Number(event.target.value)))}
          />
        </label>
        <input
          aria-label="Hex colour"
          spellCheck={false}
          value={typed}
          aria-invalid={parseHex(typed) === null}
          onChange={(event) => {
            setTyped(event.target.value);
            // Three digits may be the start of six: they count once the field is left.
            const colour = parseHex(event.target.value);
            if (colour !== null && event.target.value.replace("#", "").length === 6) {
              onChange(colour);
            }
          }}
          onBlur={() => {
            const colour = parseHex(typed);
            if (colour === null) setTyped(value);
            else if (colour !== value) onChange(colour);
          }}
        />
      </div>
    </div>
  );
}
