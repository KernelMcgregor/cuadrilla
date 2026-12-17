// The end-to-end tests' host: with `OPENFLEET_E2E=1` and `OPENFLEET_FORGE_RECORDINGS` naming a
// JSON file of `{ "github": Recording[], "gitlab": Recording[] }`, every Forge answers from
// those recorded responses (packages/forge's fake `fetch`) and never reaches a host. The file
// is read at each sign-in, so a test can write it once it knows the task's branch, and each
// read of the panel gets the whole recording again.

import { readFile } from "node:fs/promises";

import { type Forge, type ForgeKind, GitHubForge, GitLabForge } from "@openfleet/forge";

import type { PullDeps } from "./forge";

const API = { github: "https://api.github.com", gitlab: "https://gitlab.com/api/v4" };

/** The recorded Forge for an end-to-end run, or null outside one. */
export function recordedForge(env: Record<string, string | undefined>): PullDeps["forge"] | null {
  const file = env.OPENFLEET_E2E === "1" ? env.OPENFLEET_FORGE_RECORDINGS : undefined;
  if (!file) return null;
  return async (kind: ForgeKind): Promise<Forge> => {
    // Imported here, so the packaged app never loads the test double.
    const { fakeFetch } = await import("@openfleet/forge/testing");
    const recordings = JSON.parse(await readFile(file, "utf8"))[kind] ?? [];
    const { fetch } = fakeFetch(API[kind], recordings);
    return kind === "github"
      ? new GitHubForge({ token: "placeholder-token", fetch })
      : new GitLabForge({ token: "placeholder-token", fetch });
  };
}
