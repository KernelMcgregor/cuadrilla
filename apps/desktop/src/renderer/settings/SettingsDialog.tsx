// Settings, as a window over the app: its sections on the left, the open one beside them.

import { useState, type ReactNode } from "react";

import { AppearanceSettings } from "../design/AppearanceSettings";
import { Dialog } from "../design/Dialog";
import { List, ListRow } from "../design/List";
import { SkillsPanel } from "../skills/SkillsPanel";

const SECTIONS: [title: string, body: ReactNode][] = [
  ["Appearance", <AppearanceSettings />],
  ["Skills", <SkillsPanel />],
];

export function SettingsDialog({ onClose }: { onClose(): void }) {
  const [shown, setShown] = useState(0);
  const [title, body] = SECTIONS[shown];
  return (
    <Dialog title="Settings" size="wide" onClose={onClose}>
      <div className="settings">
        <nav aria-label="Settings sections">
          <List>
            {SECTIONS.map(([name], index) => (
              <ListRow
                key={name}
                title={name}
                selected={index === shown}
                onClick={() => setShown(index)}
              />
            ))}
          </List>
        </nav>
        <section aria-label={title}>{body}</section>
      </div>
    </Dialog>
  );
}
