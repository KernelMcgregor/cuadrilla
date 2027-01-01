// The project's automation profile beside its name in the top bar; it opens the profile's page.

import { PRESET_NAMES, useProfile } from "./automation";
import { useTerm } from "../design/Term";

export function ProfileBadge({
  project,
  starts,
  onOpen,
}: {
  project: string;
  /** useLiveState's. */
  starts: number;
  onOpen(): void;
}) {
  const { profile } = useProfile({ project }, starts);
  const term = useTerm("profile");
  if (profile === null) return null;
  const name = PRESET_NAMES[profile.preset];
  return (
    <>
    <button
      {...term.props}
      type="button"
      className="profile-badge"
      aria-label={`Automation: ${name}`}
      onClick={onOpen}
    >
      {name}
    </button>
    {term.tip}
    </>
  );
}
