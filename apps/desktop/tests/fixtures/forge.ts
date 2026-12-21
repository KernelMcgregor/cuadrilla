// The Pull request panel's reader on the real GitHub and GitLab adapters, answering from the
// recorded responses in ./forge/ (built from packages/forge's own recordings): no test reaches
// a host.

import { type Forge, GitHubForge, GitLabForge } from "@openfleet/forge";
import { type FakeFetch, fakeFetch, type Recording } from "@openfleet/forge/testing";

import { PullViewReader, type PullView } from "../../src/main/pullView";
// Imported rather than read from disk: a jsdom test has no file URL to read them by.
import github from "./forge/github.json";
import gitlab from "./forge/gitlab.json";

// The JSON's inferred types are narrower than `Recording` in ways that don't matter here.
const SCENARIOS = { github, gitlab } as unknown as Record<
  "github" | "gitlab",
  Record<string, Recording[]>
>;

function scenario(kind: "github" | "gitlab", name: string): Recording[] {
  const recordings = SCENARIOS[kind][name];
  if (!recordings) throw new Error(`No scenario ${name} in ${kind}.json`);
  return recordings;
}

/** The task branch the recorded pull requests come from. */
export const BRANCH = "feat/dark-theme";

export interface Recorded {
  reader: PullViewReader;
  /** Throws when a recorded request was never made (once the forge was asked for). */
  assertAllUsed(): void;
}

export function recorded(kind: "github" | "gitlab", name: string): Recorded {
  let fake: FakeFetch | null = null;
  const remote =
    kind === "github"
      ? "git@github.com:my-org/my-app.git"
      : "https://gitlab.com/my-group/my-app.git";
  const reader = new PullViewReader({
    run: async () => `${remote}\n`,
    async forge(): Promise<Forge> {
      if (kind === "github") {
        fake = fakeFetch("https://api.github.com", scenario(kind, name));
        return new GitHubForge({ token: "placeholder-token", fetch: fake.fetch });
      }
      fake = fakeFetch("https://gitlab.com/api/v4", scenario(kind, name));
      return new GitLabForge({
        token: "placeholder-token",
        botUsernames: ["review-bot"],
        fetch: fake.fetch,
      });
    },
    now: () => 0,
  });
  return { reader, assertAllUsed: () => fake?.assertAllUsed() };
}

/** The view of a recorded scenario's pull request. */
export async function recordedView(kind: "github" | "gitlab", scenario: string): Promise<PullView> {
  const { reader, assertAllUsed } = recorded(kind, scenario);
  const result = await reader.read("/repos/my-app", BRANCH);
  assertAllUsed();
  if (!result.ok || result.view === null) throw new Error(`no view: ${JSON.stringify(result)}`);
  return result.view;
}
