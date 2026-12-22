// Settings, as a window over the app: its sections on the left, the open one beside them.

import { useState, type ReactNode } from "react";

import { AppearanceSettings } from "../design/AppearanceSettings";
import { Dialog } from "../design/Dialog";
import { List, ListRow } from "../design/List";
import { SkillsPanel } from "../skills/SkillsPanel";
import { FolderSettings } from "./FolderSettings";

export const SECTION_TITLES = ["Appearance", "Folder", "Skills"] as const;

export type SectionTitle = (typeof SECTION_TITLES)[number];

const BODIES: Record<SectionTitle, ReactNode> = {
  Appearance: <AppearanceSettings />,
  Folder: <FolderSettings />,
  Skills: <SkillsPanel />,
};

export function SettingsDialog({
  section = SECTION_TITLES[0],
  onClose,
}: {
  /** The section open at first. */
  section?: SectionTitle;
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
        </nav>
        <section aria-label={shown}>{BODIES[shown]}</section>
      </div>
    </Dialog>
  );
}
