// `window.openfleet.forge` for tests whose screens don't sign in to a host.

import type { OpenfleetApi } from "../../src/preload";

export function noForge(): OpenfleetApi["forge"] {
  return {
    signIn: async () => ({ ok: false, error: "unused" }),
    openPage: async () => {},
    cancel: async () => {},
  };
}
