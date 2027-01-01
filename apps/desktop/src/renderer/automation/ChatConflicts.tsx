// What the project's skills say otherwise than a chat's own profile, under the Profile row of the
// chat's settings (docs/design/40), with the project's switch that lets the profile win. A chat
// that follows its project shows none here: they are on the project's page.

import { Icon } from "../design/Icon";
import { Switch } from "../design/Switch";
import type { Changes, Profile } from "./automation";

/** The dials a skill can set, by their names on the Automation page. */
const TITLES: Record<string, string> = {
  permissions: "Agents may",
  commit: "Commit",
  push: "Push",
  pull_request: "Pull request",
  merge: "Merge",
};

export function ChatConflicts({
  chat,
  project,
}: {
  /** The chat's profile; null until it is read. */
  chat: Profile | null;
  /** The project's (useProfile), which keeps the switch. */
  project: { error: string | null; change(changes: Changes): Promise<void> };
}) {
  if (chat === null || !chat.own || chat.conflicts.length === 0) return null;
  return (
    <div className="chat-conflicts" role="group" aria-label="Skills and the profile">
      {chat.conflicts.map(({ dial, skill, file, line, profile_wins }) => {
        const title = TITLES[dial] ?? dial;
        return (
          <div key={`${dial} ${file}`} className="chat-conflict">
            <Icon name="warning" size="sm" />
            <p title={file}>
              <strong>{title}</strong>, <strong>{skill}</strong> skill: <q>{line}</q>
            </p>
            <div>
              <span aria-hidden="true">Profile wins in this project</span>
              <Switch
                label={`${title}: profile wins over the ${skill} skill in this project`}
                on={profile_wins}
                onChange={(on) => void project.change({ profile_wins: { dial, file, on } })}
              />
            </div>
          </div>
        );
      })}
      {project.error !== null && (
        <p className="error" role="alert">
          {project.error}
        </p>
      )}
    </div>
  );
}
