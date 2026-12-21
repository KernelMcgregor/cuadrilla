// `window.openfleet.release` for tests whose screens don't show an update notice.

import type { OpenfleetApi } from "../../src/preload";

export function noRelease(): OpenfleetApi["release"] {
  return {
    status: async () => ({ state: "idle" }),
    onStatus: () => () => {},
    open: async () => {},
  };
}
