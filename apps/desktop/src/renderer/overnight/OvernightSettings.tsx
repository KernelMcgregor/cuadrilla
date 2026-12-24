// Settings > Overnight mode: the same switch as the top bar's, with what it does.

import { Setting } from "../design/AppearanceSettings";
import { useLiveState } from "../tasks/useLiveState";
import { EXPLAIN, OvernightControl } from "./OvernightControl";

export function OvernightSettings() {
  const { state, running } = useLiveState();
  return (
    <Setting
      title="Overnight mode"
      about={`Until a time you choose (HH:MM, the next one), agents act without asking. ${EXPLAIN}`}
    >
      <OvernightControl state={state} running={running} />
    </Setting>
  );
}
