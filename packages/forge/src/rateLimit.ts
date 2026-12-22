// A host's rate limit: how much of it is left, and the error when it is used up. Hosts allow a
// number of requests an hour per user, shared with the user's own CLI and the agents'.

import type { ForgeKind } from "./types.js";

export interface RateLimit {
  limit: number;
  remaining: number;
  /** When the count starts again, in milliseconds since the epoch. */
  resetAt: number;
}

const NAMES: Record<ForgeKind, string> = { github: "GitHub", gitlab: "GitLab" };

/** How long to wait when a host refuses for going too fast without saying until when. */
const UNSAID_WAIT_MS = 60_000;

/** Thrown when the host refuses a request because its rate limit is reached. */
export class ForgeRateLimitError extends Error {
  override readonly name = "ForgeRateLimitError";

  constructor(
    readonly forge: ForgeKind,
    /** When to ask again, in milliseconds since the epoch. */
    readonly resetAt: number,
  ) {
    const time = new Date(resetAt).toISOString().slice(0, 16).replace("T", " ");
    super(`${NAMES[forge]}'s rate limit is reached until ${time} UTC.`);
  }
}

/** Response headers by lower-case name. */
type Headers = Record<string, string | number | undefined>;

const asNumber = (value: string | number | undefined): number | null => {
  const number = value === undefined || value === "" ? NaN : Number(value);
  return Number.isFinite(number) ? number : null;
};

/** The limit GitHub's headers tell of, and which of its limits it is; null without them. */
export function readRateLimit(headers: Headers): { resource: string; rate: RateLimit } | null {
  const limit = asNumber(headers["x-ratelimit-limit"]);
  const remaining = asNumber(headers["x-ratelimit-remaining"]);
  const reset = asNumber(headers["x-ratelimit-reset"]);
  if (limit === null || remaining === null || reset === null) return null;
  const resource = String(headers["x-ratelimit-resource"] ?? "core");
  return { resource, rate: { limit, remaining, resetAt: reset * 1000 } };
}

/** When a refused request may be made again, or null when the refusal isn't about the rate:
 *  a 403 is one only when the host says to wait, says none are left, or names the limit. */
export function retryTime(status: number, headers: Headers, message: string, now: number): number | null {
  if (status !== 403 && status !== 429) return null;
  const wait = asNumber(headers["retry-after"]);
  if (wait !== null) return now + wait * 1000;
  const rate = readRateLimit(headers)?.rate;
  if (rate?.remaining === 0) return rate.resetAt;
  return status === 429 || /rate limit/i.test(message) ? now + UNSAID_WAIT_MS : null;
}
