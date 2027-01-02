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
  TrackerError,
} from "@openfleet/forge";

import type { PullDeps } from "./forge";
import { type ActionDeps, cliGitLab } from "./issueActions";
import { cliGitHub, keyedLinear, type TrackerDeps } from "./trackers";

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

/** The same for a tracker, which is read again every two minutes with one sign-in: once a recording
 *  has answered, the whole file answers again from its start, as a host would. */
async function recordedAgain(file: string, kind: "github" | "linear"): Promise<typeof fetch> {
  let answers = await recordedFetch(file, kind);
  return async (...request) => {
    try {
      return await answers(...request);
    } catch {
      answers = await recordedFetch(file, kind);
      return answers(...request);
    }
  };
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

/** The recorded GitHub tracker for an end-to-end run, or null outside one. A run without
 *  recordings has none: a tracker is read as soon as a folder opens, and must not reach a host. */
export function recordedGitHub(
  env: Record<string, string | undefined>,
): TrackerDeps["github"] | null {
  if (env.OPENFLEET_E2E !== "1") return null;
  const file = recordingsFile(env);
  return async (repo, status) => {
    if (file === null) throw new TrackerError("No recorded GitHub in this run.");
    return cliGitHub(repo, status, {
      token: "placeholder-token",
      fetch: await recordedAgain(file, "github"),
    });
  };
}

/** GitLab's recorded issues for an end-to-end run, or null outside one; none without recordings. */
export function recordedGitLab(
  env: Record<string, string | undefined>,
): ActionDeps["gitlab"] | null {
  if (env.OPENFLEET_E2E !== "1") return null;
  const file = recordingsFile(env);
  return async (repo, host) => {
    if (file === null) throw new TrackerError("No recorded GitLab in this run.");
    return cliGitLab(repo, host, {
      token: "placeholder-token",
      fetch: await recordedFetch(file, "gitlab"),
    });
  };
}

/** The recorded Linear tracker for an end-to-end run, or null outside one; none without
 *  recordings, as for GitHub. */
export function recordedLinearTracker(
  env: Record<string, string | undefined>,
): TrackerDeps["linear"] | null {
  if (env.OPENFLEET_E2E !== "1") return null;
  const file = recordingsFile(env);
  return async (team) => {
    if (file === null) throw new TrackerError("No recorded Linear in this run.");
    return keyedLinear(team, async () => "placeholder-token", {
      fetch: await recordedAgain(file, "linear"),
    });
  };
}
