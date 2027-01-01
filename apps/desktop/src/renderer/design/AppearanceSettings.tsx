// The Appearance settings: theme, accent, density, text size, code font and motion. Each change
// shows at once, in every window, and is kept.

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

import { fromHue, hueOf, parseHex, SWATCHES } from "./accent";
import { mac } from "../palette/keys";
import {
  changeAppearance,
  CODE_FONTS,
  DENSITIES,
  TEXT_SIZES,
  THEMES,
  useAppearance,
  useSystemLessMotion,
  type Appearance,
} from "./appearance";
import { Segmented } from "./Segmented";
import { Select } from "./Select";
import { Switch } from "./Switch";

const FONT_NAMES: Record<Appearance["codeFont"], string> = {
  jetbrains: "JetBrains Mono",
  system: "System",
  menlo: "Menlo",
  courier: "Courier New",
};

const named = <T extends string>(choices: readonly T[]) =>
  choices.map((choice) => [choice, choice[0].toUpperCase() + choice.slice(1)] as const);

export function AppearanceSettings() {
  const { theme, accent, density, textSize, codeFont, motion } = useAppearance();
  const asked = useSystemLessMotion();
  const system = mac() ? "macOS" : "the computer";
  return (
    <div>
      <Setting title="Theme" about={`Follows ${system} when set to System`}>
        <Segmented
          label="Theme"
          options={named(THEMES)}
          value={theme}
          onChange={(theme) => changeAppearance({ theme })}
        />
      </Setting>
      <Setting title="Accent colour" about="Buttons, selection, progress and focus rings">
        <AccentPicker value={accent} onChange={(accent) => changeAppearance({ accent })} />
      </Setting>
      <Setting title="Preview">
        <div className="ui-look" aria-hidden>
          <span data-look="primary">Primary</span>
          <span data-look="secondary">Secondary</span>
          <span data-look="selected">Selected chat</span>
          <span data-look="count">2</span>
        </div>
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
      <Setting title="Code font" about="Diffs, terminal and paths">
        <Select
          aria-label="Code font"
          value={codeFont}
          onChange={({ target }) =>
            changeAppearance({ codeFont: target.value as Appearance["codeFont"] })
          }
        >
          {CODE_FONTS.map((font) => (
            <option key={font} value={font}>
              {FONT_NAMES[font]}
            </option>
          ))}
        </Select>
      </Setting>
      <Setting
        title="Reduce motion"
        about={
          asked
            ? `On, as ${system} asks for it`
            : `Things fade and don't move, as when ${system} asks for it`
        }
      >
        <Switch
          label="Reduce motion"
          on={asked || motion === "reduced"}
          disabled={asked}
          onChange={(less) => changeAppearance({ motion: less ? "reduced" : "full" })}
        />
      </Setting>
    </div>
  );
}

/** One row of a Settings section: what it is on the left, its control on the right, and under the
 *  control what went wrong with it. */
export function Setting({
  title,
  about,
  error = null,
  children,
}: {
  title: string;
  about?: string;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <section className="ui-setting">
      <div>
        <h3>{title}</h3>
        {about !== undefined && <p>{about}</p>}
      </div>
      <div className="ui-setting-control">
        {children}
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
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
  const [typed, setTyped] = useState(value.toUpperCase());
  useEffect(() => setTyped(value.toUpperCase()), [value]);

  return (
    <div className="ui-accent" role="group" aria-label="Accent colour">
      <div className="ui-swatches">
        {SWATCHES.map(([name, colour]) => (
          <div key={name}>
            <button
              type="button"
              className="ui-swatch"
              aria-label={name}
              aria-pressed={colour === value}
              style={{ "--swatch": colour } as CSSProperties}
              onClick={() => onChange(colour)}
            />
            <span aria-hidden>{name}</span>
          </div>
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
            if (colour === null) setTyped(value.toUpperCase());
            else if (colour !== value) onChange(colour);
          }}
        />
      </div>
    </div>
  );
}
