// Octokit as the GitHub adapters use it.

import { Octokit } from "@octokit/rest";

export interface GitHubOptions {
  token: string;
  /** The API's base URL; GitHub Enterprise Server's is `https://<host>/api/v3`. */
  baseUrl?: string;
  /** Replaces the global `fetch`; tests pass one that answers from recorded responses. */
  fetch?: typeof fetch;
}

export function createOctokit(options: GitHubOptions): Octokit {
  return new Octokit({
    auth: options.token,
    ...(options.baseUrl && { baseUrl: options.baseUrl }),
    ...(options.fetch && { request: { fetch: options.fetch } }),
    // Octokit logs failed requests to the console by default; the app reports errors itself.
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  });
}
