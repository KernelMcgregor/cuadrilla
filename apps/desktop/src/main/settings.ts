// The service's home and port. The packaged app defaults to the real home and port; a
// development run (`pnpm dev`, the end-to-end build) refuses them, so it never touches
// ~/.orchestrator or a running service on 8787 (AGENTS.md).

import { resolve } from "node:path";

import { orchHome } from "./system";

export const DEFAULT_PORT = 8787;

export interface ServiceSettings {
  home: string;
  port: number;
}

function parsePort(value: string): number {
  const port = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`OPENFLEET_SERVICE_PORT is not a port: ${value}`);
  }
  return port;
}

/** The home and port from the environment. Throws when `packaged` is false and either variable
 *  is unset, or names the real home or the default port. */
export function serviceSettings(
  env: Record<string, string | undefined>,
  packaged: boolean,
): ServiceSettings {
  const home = orchHome(env);
  const port = env.OPENFLEET_SERVICE_PORT ? parsePort(env.OPENFLEET_SERVICE_PORT) : DEFAULT_PORT;
  if (packaged) return { home, port };

  const problems: string[] = [];
  if (!env.ORCH_HOME) problems.push("ORCH_HOME is not set");
  else if (resolve(home) === resolve(orchHome({}))) problems.push("ORCH_HOME is the real home");
  if (!env.OPENFLEET_SERVICE_PORT) problems.push("OPENFLEET_SERVICE_PORT is not set");
  else if (port === DEFAULT_PORT) problems.push(`OPENFLEET_SERVICE_PORT is ${DEFAULT_PORT}`);
  if (problems.length > 0) {
    throw new Error(
      `${problems.join("; ")}. In development, set ORCH_HOME and OPENFLEET_SERVICE_PORT to a ` +
        `temporary home and a port other than ${DEFAULT_PORT} (apps/desktop/README.md).`,
    );
  }
  return { home, port };
}
