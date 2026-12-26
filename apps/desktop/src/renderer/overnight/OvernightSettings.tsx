// Settings > General, Overnight mode: the same switch as the top bar's.

import { Setting } from "../design/AppearanceSettings";
import { useLiveState } from "../tasks/useLiveState";
import { OvernightControl } from "./OvernightControl";

export function OvernightSettings() {
  const { state, running } = useLiveState();
  return (
    <Setting title="Overnight mode" about="Agents act without asking until this time">
      <OvernightControl state={state} running={running} />
    </Setting>
  );
}
