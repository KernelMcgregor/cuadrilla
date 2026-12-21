// `window.openfleet.folder` for a window with a folder, or without one.

import type { Folder } from "../../src/main/folders";
import type { OpenfleetApi } from "../../src/preload";

export const MY_APP: Folder = { path: "/src/my-app", name: "my-app" };

export function fakeFolder(folder: Folder | null = MY_APP): OpenfleetApi["folder"] {
  return {
    current: async () => folder,
    onChanged: () => () => {},
    recent: async () => [],
    pick: async () => ({ state: "cancelled" }),
    openRecent: async () => ({ state: "cancelled" }),
    init: async () => ({ state: "cancelled" }),
  };
}
