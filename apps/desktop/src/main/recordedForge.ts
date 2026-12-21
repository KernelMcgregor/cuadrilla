// The end-to-end tests' host: with `OPENFLEET_E2E=1` and `OPENFLEET_FORGE_RECORDINGS` naming a
// JSON file of `{ "github": Recording[], "gitlab": Recording[], "linear": Recording[] }`, every
// Forge and Linear answers from those recorded responses (packages/forge's fake `fetch`) and
// never reaches a host. The file is read at each sign-in, so a test can write it once it knows
// the task's branch, and each read of the panel gets the whole recording again.

import { readFile } from "node:fs/promises";

import {
  type Forge,
  type ForgeKind,
  GitHubForge,
  GitLabForge,
  LinearIssueSource,
} from "@openfleet/forge";

import type { PullDeps } from "./forge";
import type { LinearSource } from "./issueSource";

const API = {
  github: "https://api.github.com",
  gitlab: "https://gitlab.com/api/v4",
  linear: "https://api.linear.app/graphql",
};

function recordingsFile(env: Record<string, string | undefined>): string | null {
  return (env.OPENFLEET_E2E === "1" && env.OPENFLEET_FORGE_RECORDINGS) || null;
}

/** A fake `fetch` answering from the file's recordings for `kind`. */
async function recordedFetch(file: string, kind: keyof typeof API): Promise<typeof fetch> {
  // Imported here, so the packaged app never loads the test double.
  const { fakeFetch } = await import("@openfleet/forge/testing");
  const recordings = JSON.parse(await readFile(file, "utf8"))[kind] ?? [];
  return fakeFetch(API[kind], recordings).fetch;
}

/** The recorded Forge for an end-to-end run, or null outside one. */
export function recordedForge(env: Record<string, string | undefined>): PullDeps["forge"] | null {
  const file = recordingsFile(env);
  if (file === null) return null;
  return async (kind: ForgeKind): Promise<Forge> => {
    const fetch = await recordedFetch(file, kind);
    return kind === "github"
      ? new GitHubForge({ token: "placeholder-token", fetch })
      : new GitLabForge({ token: "placeholder-token", fetch });
  };
}

/** The recorded Linear for an end-to-end run, or null outside one. */
export function recordedLinear(
  env: Record<string, string | undefined>,
): (() => Promise<LinearSource>) | null {
  const file = recordingsFile(env);
  if (file === null) return null;
  return async () =>
    new LinearIssueSource({ token: "placeholder-token", fetch: await recordedFetch(file, "linear") });
}
