// Settings, as a window over the app (ADR 0015, docs/design/22 and 31): its sections on the
// left, the open project's before those of every project, and the open one beside them. Everything but the
// run commands and what sets up a worktree is saved as you go. ⌘, opens it, from the page or the app menu.

import { useState, type ReactNode } from "react";

import { AutomationSettings } from "../automation/AutomationSettings";
import { AppearanceSettings, Setting } from "../design/AppearanceSettings";
import { Button, IconButton } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { List, ListRow } from "../design/List";
import { BranchFlowSettings } from "../flow/BranchFlowSettings";
import { useLiveState } from "../tasks/useLiveState";
import { RunCommandSettings } from "../runs/RunCommandSettings";
import { WorktreeSettings } from "../setup/WorktreeSettings";
import { CapabilitySettings } from "./CapabilitySettings";
import { AdvancedSettings, ChatsSettings } from "./ChatsSettings";
import { DictationSettings } from "./DictationSettings";
import { FolderSettings } from "./FolderSettings";
import { GeneralSettings, NotificationSettings } from "./GeneralSettings";
import { GitSettings } from "./GitSettings";
import { KeyboardSettings } from "./KeyboardSettings";
import { LimitSettings } from "./LimitSettings";

/** The sections about the window's project, under its name. */
const PROJECT_SECTIONS = ["Automation", "Branch flow", "Worktrees", "Run commands"] as const;

const EVERY_PROJECT = [
  "General",
  "Appearance",
  "Capabilities",
  "Agents and models",
  "Automation defaults",
  "Workflows",
  "Chats",
  "Git and GitHub",
  "Notifications",
  "Keyboard",
  "Dictation",
  "Usage and limits",
  "Advanced",
] as const;

const SECTION_TITLES = [...PROJECT_SECTIONS, ...EVERY_PROJECT];

export type SectionTitle = (typeof SECTION_TITLES)[number];

/** The section the gear and ⌘, open. */
export const FIRST_SECTION: SectionTitle = "Appearance";

/** The sections whose settings the service keeps: until it has said what they are, there is nothing
 *  true to show. */
const FROM_SERVICE: readonly SectionTitle[] = [
  "Automation",
  "Branch flow",
  "Worktrees",
  "Run commands",
  "General",
  "Capabilities",
  "Agents and models",
  "Automation defaults",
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
  ["Diagrams", "Capabilities"],
  ["Release branch", "Branch flow"],
];

/** What Settings may ask of the window. */
export interface SettingsActions {
  /** Closes Settings and shows the Workflows view. */
  openWorkflows(): void;
  /** The same, on its Skills and tools. */
  openSkills(): void;
}

/** What a section is drawn from. */
interface SectionProps extends SettingsActions {
  /** The window's project; undefined with no folder open. */
  project: string | undefined;
}

const SECTIONS: Record<SectionTitle, (props: SectionProps) => ReactNode> = {
  Automation: ({ project }) =>
    project === undefined ? null : <AutomationSettings key={project} project={project} />,
  "Branch flow": ({ project }) =>
    project === undefined ? null : <BranchFlowSettings key={project} project={project} />,
  Worktrees: ({ project }) =>
    project === undefined ? null : <WorktreeSettings key={project} project={project} />,
  "Run commands": ({ project }) =>
    project === undefined ? null : <RunCommandSettings key={project} project={project} />,
  "Automation defaults": () => <AutomationSettings />,
  General: () => <GeneralSettings />,
  Appearance: () => <AppearanceSettings />,
  Capabilities: () => <CapabilitySettings />,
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
    <Setting title="Workflows" about="Who works on a chat, and in what order">
      <Button onClick={openWorkflows}>Open Workflows</Button>
    </Setting>
  ),
  Chats: () => <ChatsSettings />,
  "Git and GitHub": () => <GitSettings />,
  Notifications: () => <NotificationSettings />,
  Keyboard: () => <KeyboardSettings />,
  Dictation: () => <DictationSettings />,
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
  const project = state?.projects[0]?.name;
  const rows = (names: readonly SectionTitle[]) => (
    <List>
      {names.map((name) => (
        <ListRow
          key={name}
          title={name}
          selected={name === shown}
          onClick={() => setShown(name)}
        />
      ))}
    </List>
  );
  return (
    <Dialog title="Settings" size="window" onClose={onClose}>
      <div className="settings">
        <nav aria-label="Settings sections">
          <h2>Settings</h2>
          {project !== undefined && (
            <>
              <h3>{project}</h3>
              {rows(PROJECT_SECTIONS)}
            </>
          )}
          <h3>All projects</h3>
          {rows(EVERY_PROJECT)}
        </nav>
        {/* No landmark: a section may have the name of one under the window, such as Chats. */}
        <div className="settings-section" role="group" aria-labelledby="settings-section">
          <div className="settings-header">
            <h2 id="settings-section">{shown}</h2>
            {PROJECT_SECTIONS.some((name) => name === shown) && <span>{project}</span>}
            <IconButton icon="close" label="Close" onClick={onClose} />
          </div>
          <div className="settings-body" key={shown}>
            {state === null && FROM_SERVICE.includes(shown) ? (
              <p className="placeholder">Waiting for the service.</p>
            ) : (
              SECTIONS[shown]({ ...actions, project })
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
