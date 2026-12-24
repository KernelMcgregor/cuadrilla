// Settings, as a window over the app (ADR 0015): its sections on the left, the open one beside
// them. Everything is saved as you go. ⌘, opens it, from the page or the app menu.

import { useState, type ReactNode } from "react";

import { AppearanceSettings } from "../design/AppearanceSettings";
import { Button } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { List, ListRow } from "../design/List";
import { OvernightSettings } from "../overnight/OvernightSettings";
import { SkillsPanel } from "../skills/SkillsPanel";
import { FolderSettings } from "./FolderSettings";
import { LimitSettings } from "./LimitSettings";

export const SECTION_TITLES = [
  "Appearance",
  "Agents and models",
  "Skills",
  "Workflows",
  "Usage and limits",
  "Overnight mode",
] as const;

export type SectionTitle = (typeof SECTION_TITLES)[number];

/** What Settings may ask of the window. */
export interface SettingsActions {
  /** Closes Settings and shows the Workflows view. */
  openWorkflows(): void;
}

const SECTIONS: Record<SectionTitle, (actions: SettingsActions) => ReactNode> = {
  Appearance: () => <AppearanceSettings />,
  "Agents and models": () => <FolderSettings />,
  Skills: () => <SkillsPanel />,
  Workflows: ({ openWorkflows }) => (
    <div className="settings-workflows">
      <Button onClick={openWorkflows}>Open Workflows</Button>
    </div>
  ),
  "Usage and limits": () => <LimitSettings />,
  "Overnight mode": () => <OvernightSettings />,
};

export function SettingsDialog({
  section = SECTION_TITLES[0],
  actions,
  onClose,
}: {
  /** The section open at first. */
  section?: SectionTitle;
  actions: SettingsActions;
  onClose(): void;
}) {
  const [shown, setShown] = useState(section);
  return (
    <Dialog title="Settings" size="wide" onClose={onClose}>
      <div className="settings">
        <nav aria-label="Settings sections">
          <List>
            {SECTION_TITLES.map((name) => (
              <ListRow
                key={name}
                title={name}
                selected={name === shown}
                onClick={() => setShown(name)}
              />
            ))}
          </List>
          <p className="settings-foot">Saved as you go.</p>
        </nav>
        <section aria-labelledby="settings-section">
          <header className="settings-header">
            <h2 id="settings-section">{shown}</h2>
          </header>
          {SECTIONS[shown](actions)}
        </section>
      </div>
    </Dialog>
  );
}
