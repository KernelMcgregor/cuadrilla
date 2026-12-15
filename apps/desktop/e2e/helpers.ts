// What the end-to-end tests share: a free port, and launching the built app against the real
// service in a temporary home, with nothing shown on the desktop.

import { createServer } from "node:net";
import { resolve } from "node:path";

import { _electron as electron } from "@playwright/test";

export function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.on("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => done(typeof address === "object" && address ? address.port : 0));
    });
  });
}

export function launch(home: string, port: number, env: Record<string, string> = {}) {
  return electron.launch({
    args: [resolve(__dirname, "..")],
    env: {
      ...process.env,
      ORCH_HOME: home,
      OPENFLEET_SERVICE_PORT: String(port),
      OPENFLEET_E2E: "1",
      ORCH_DESKTOP_NOTIFICATIONS: "off",
      ...env,
    },
  });
}
