import { homedir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DEFAULT_PORT, serviceSettings } from "../src/main/settings";

const REAL_HOME = join(homedir(), ".orchestrator");

describe("serviceSettings in development", () => {
  it("uses ORCH_HOME and OPENFLEET_SERVICE_PORT when both are set", () => {
    expect(
      serviceSettings({ ORCH_HOME: "/tmp/dev-home", OPENFLEET_SERVICE_PORT: "8790" }, false),
    ).toEqual({ home: "/tmp/dev-home", port: 8790 });
  });

  it("refuses to start with neither variable set", () => {
    expect(() => serviceSettings({}, false)).toThrow(
      /set ORCH_HOME and OPENFLEET_SERVICE_PORT/,
    );
  });

  it("refuses to start with only one of them set", () => {
    expect(() => serviceSettings({ ORCH_HOME: "/tmp/dev-home" }, false)).toThrow(
      /OPENFLEET_SERVICE_PORT is not set/,
    );
    expect(() => serviceSettings({ OPENFLEET_SERVICE_PORT: "8790" }, false)).toThrow(
      /ORCH_HOME is not set/,
    );
  });

  it("refuses the real home and the default port", () => {
    expect(() =>
      serviceSettings({ ORCH_HOME: "~/.orchestrator", OPENFLEET_SERVICE_PORT: "8790" }, false),
    ).toThrow(/ORCH_HOME is the real home/);
    expect(() =>
      serviceSettings({ ORCH_HOME: `${REAL_HOME}/`, OPENFLEET_SERVICE_PORT: "8790" }, false),
    ).toThrow(/ORCH_HOME is the real home/);
    expect(() =>
      serviceSettings({ ORCH_HOME: "/tmp/dev-home", OPENFLEET_SERVICE_PORT: "8787" }, false),
    ).toThrow(/OPENFLEET_SERVICE_PORT is 8787/);
  });
});

describe("serviceSettings in the packaged app", () => {
  it("defaults to ~/.orchestrator and port 8787", () => {
    expect(serviceSettings({}, true)).toEqual({ home: REAL_HOME, port: DEFAULT_PORT });
    expect(DEFAULT_PORT).toBe(8787);
  });

  it("still takes the variables when they are set", () => {
    expect(
      serviceSettings({ ORCH_HOME: "/data/home", OPENFLEET_SERVICE_PORT: "9000" }, true),
    ).toEqual({ home: "/data/home", port: 9000 });
  });

  it("rejects a port that isn't one", () => {
    for (const port of ["0", "65536", "80a", "1.5"]) {
      expect(() => serviceSettings({ OPENFLEET_SERVICE_PORT: port }, true)).toThrow(
        `OPENFLEET_SERVICE_PORT is not a port: ${port}`,
      );
    }
  });
});
