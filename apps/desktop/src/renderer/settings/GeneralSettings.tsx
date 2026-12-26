// Settings > General and Settings > Notifications: what the service does on this computer,
// whatever the folder.

import { OvernightSettings } from "../overnight/OvernightSettings";
import { ServiceSwitch } from "./ServiceSwitch";

export function GeneralSettings() {
  return (
    <div>
      <OvernightSettings />
      <ServiceSwitch
        name="keep_awake"
        title="Keep awake"
        about="No sleep while an agent works"
      />
    </div>
  );
}

export function NotificationSettings() {
  return (
    <ServiceSwitch
      name="desktop_notifications"
      title="Desktop notifications"
      about="When a chat needs you, or has finished"
    />
  );
}
