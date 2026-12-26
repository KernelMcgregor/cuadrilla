// Settings > Keyboard: the window's shortcuts (palette/keys.ts, and the app menu in main/index.ts).

import { Setting } from "../design/AppearanceSettings";
import { mac, shortcut, TERMINAL_KEYS } from "../palette/keys";

const shifted = (key: string) => (mac() ? `⇧⌘${key}` : `Ctrl+Shift+${key}`);

export function KeyboardSettings() {
  const keys: [title: string, about: string, keys: string][] = [
    ["Search", "Chats, files and commands", shortcut("K")],
    ["New chat", "In this folder", shortcut("N")],
    ["Open folder", "In this window", shortcut("O")],
    ["New window", "For another folder", shifted("N")],
    ["Terminal", "Open it, and go back", TERMINAL_KEYS()],
    ["Settings", "This window", shortcut(",")],
  ];
  return (
    <div>
      {keys.map(([title, about, text]) => (
        <Setting key={title} title={title} about={about}>
          <kbd className="settings-key">{text}</kbd>
        </Setting>
      ))}
    </div>
  );
}
