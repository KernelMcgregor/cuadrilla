// Settings, as a window over the app (ADR 0015, docs/design/22): its sections on the left, the
// open one beside them. Everything is saved as you go. ⌘, opens it, from the page or the app menu.

import { useState, type ReactNode } from "react";

import { AppearanceSettings } from "../design/AppearanceSettings";
import { Button, IconButton } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { List, ListRow } from "../design/List";
import { useLiveState } from "../tasks/useLiveState";
import { AdvancedSettings, ChatsSettings } from "./ChatsSettings";
import { FolderSettings } from "./FolderSettings";
import { GeneralSettings, NotificationSettings } from "./GeneralSettings";
import { GitSettings } from "./GitSettings";
import { KeyboardSettings } from "./KeyboardSettings";
import { LimitSettings } from "./LimitSettings";

export const SECTION_TITLES = [
  "General",
  "Appearance",
  "Agents and models",
  "Workflows",
  "Chats",
  "Git and GitHub",
  "Notifications",
  "Keyboard",
  "Usage and limits",
  "Advanced",
] as const;

export type SectionTitle = (typeof SECTION_TITLES)[number];

/** The section the gear and ⌘, open. */
export const FIRST_SECTION: SectionTitle = "Appearance";

/** The sections whose settings the service keeps: until it has said what they are, there is nothing
 *  true to show. */
const FROM_SERVICE: readonly SectionTitle[] = [
  "General",
  "Agents and models",
  "Chats",
  "Notifications",
  "Usage and limits",
  "Advanced",
];

/** What the palette finds in Settings: every section, and what is inside one by its own name. */
export const SETTINGS_FOUND: readonly (readonly [name: string, section: SectionTitle])[] = [
  ...SECTION_TITLES.map((title) => [title, title] as const),
  ["Overnight mode", "General"],
  ["Accent colour", "Appearance"],
  ["Skills", "Agents and models"],
];

/** What Settings may ask of the window. */
export interface SettingsActions {
  /** Closes Settings and shows the Workflows view. */
  openWorkflows(): void;
  /** The same, on its Skills and tools. */
  openSkills(): void;
}

const SECTIONS: Record<SectionTitle, (actions: SettingsActions) => ReactNode> = {
  General: () => <GeneralSettings />,
  Appearance: () => <AppearanceSettings />,
  "Agents and models": ({ openSkills }) => (
    <>
      <FolderSettings />
      <section className="settings-skills" aria-labelledby="settings-skills">
        <h3 id="settings-skills">Skills</h3>
        <Button onClick={openSkills}>Open Skills and tools</Button>
      </section>
    </>
  ),
  Workflows: ({ openWorkflows }) => (
    <div className="settings-workflows">
      <Button onClick={openWorkflows}>Open Workflows</Button>
    </div>
  ),
  Chats: () => <ChatsSettings />,
  "Git and GitHub": () => <GitSettings />,
  Notifications: () => <NotificationSettings />,
  Keyboard: () => <KeyboardSettings />,
  "Usage and limits": () => <LimitSettings />,
  Advanced: () => <AdvancedSettings />,
};

export function SettingsDialog({
  section = FIRST_SECTION,
  actions,
  onClose,
}: {
  /** The section open at first. */
  section?: SectionTitle;
  actions: SettingsActions;
  onClose(): void;
}) {
  const [shown, setShown] = useState(section);
  const { state } = useLiveState();
  return (
    <Dialog title="Settings" size="window" onClose={onClose}>
      <div className="settings">
        <nav aria-label="Settings sections">
          <h2>Settings</h2>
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
          <p className="settings-foot">Saved as you go</p>
        </nav>
        {/* No landmark: a section may have the name of one under the window, such as Chats. */}
        <div className="settings-section" role="group" aria-labelledby="settings-section">
          <div className="settings-header">
            <h2 id="settings-section">{shown}</h2>
            <IconButton icon="close" label="Close" onClick={onClose} />
          </div>
          <div className="settings-body" key={shown}>
            {state === null && FROM_SERVICE.includes(shown) ? (
              <p className="placeholder">Waiting for the service.</p>
            ) : (
              SECTIONS[shown](actions)
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
