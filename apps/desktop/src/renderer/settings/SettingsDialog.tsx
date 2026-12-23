// Settings, as a window over the app (ADR 0015): its sections on the left, the open one beside
// them. Each section says whose settings it holds: yours, in every window, or the window's
// folder's. Everything is saved as you go. ⌘, opens it, from the page or the app menu.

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

interface Section {
  /** Whose settings it holds. */
  whose: string;
  body(actions: SettingsActions): ReactNode;
}

const SECTIONS: Record<SectionTitle, Section> = {
  Appearance: { whose: "Yours, in every window", body: () => <AppearanceSettings /> },
  "Agents and models": {
    whose: "This folder's: what its new chats run on",
    body: () => <FolderSettings />,
  },
  Skills: { whose: "This folder's, yours and the vendored ones", body: () => <SkillsPanel /> },
  Workflows: {
    whose: "This folder's and yours",
    body: ({ openWorkflows }) => (
      <div className="settings-workflows">
        <p>
          A workflow is the steps a chat follows and the agents it starts. New chat picks one,
          Auto by default. They are made, checked and changed in the Workflows view.
        </p>
        <Button onClick={openWorkflows}>Open Workflows</Button>
      </div>
    ),
  },
  "Usage and limits": { whose: "Yours, for every folder", body: () => <LimitSettings /> },
  "Overnight mode": { whose: "Yours, for every folder", body: () => <OvernightSettings /> },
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
          <p className="settings-saved">Saved as you go.</p>
        </nav>
        <section aria-labelledby="settings-section">
          <header className="settings-header">
            <h2 id="settings-section">{shown}</h2>
            <p>{SECTIONS[shown].whose}</p>
          </header>
          {SECTIONS[shown].body(actions)}
        </section>
      </div>
    </Dialog>
  );
}
