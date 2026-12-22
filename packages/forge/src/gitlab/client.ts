// A small client for GitLab's REST API v4: the adapter needs a handful of endpoints, and a plain
// `fetch` lets tests answer from recorded responses (see ADR 0003).

import { ForgeRateLimitError, retryTime } from "../rateLimit.js";

export class GitLabError extends Error {
  override readonly name = "GitLabError";

  constructor(
    readonly status: number,
    method: string,
    path: string,
    detail: string,
  ) {
    super(`GitLab ${method} ${path}: ${status} ${detail}`);
  }
}

type Query = Record<string, string | number | boolean | undefined>;

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  /** Return the body as text, not JSON (job logs). */
  text?: boolean;
}

const PAGE = 100;

export class GitLabClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const { data } = await this.send<T>(method, path, options);
    return data;
  }

  /** Every page of a list, following `x-next-page`, up to `limit` items. */
  async list<T>(path: string, query: Query = {}, limit = Infinity): Promise<T[]> {
    const items: T[] = [];
    let page: string | null = "1";
    while (page && items.length < limit) {
      const response: { data: T[]; headers: Headers } = await this.send<T[]>("GET", path, {
        query: { ...query, per_page: Math.min(PAGE, limit), page },
      });
      items.push(...response.data);
      page = response.headers.get("x-next-page") || null;
    }
    return items.slice(0, limit);
  }

  private async send<T>(method: string, path: string, options: RequestOptions): Promise<{ data: T; headers: Headers }> {
    const url = new URL(`${this.baseUrl.replace(/\/$/, "")}${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
    const response = await this.fetchFn(url, {
      method,
      headers: {
        // Works for personal access tokens and the OAuth token `glab auth login` stores.
        authorization: `Bearer ${this.token}`,
        accept: options.text ? "text/plain" : "application/json",
        ...(options.body !== undefined && { "content-type": "application/json" }),
      },
      ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
    });
    if (!response.ok) {
      const headers = Object.fromEntries(response.headers);
      const retryAt = response.status === 429 ? retryTime(429, headers, "", Date.now()) : null;
      if (retryAt !== null) {
        throw new ForgeRateLimitError("gitlab", retryAt);
      }
      throw new GitLabError(response.status, method, path, await errorDetail(response));
    }
    const data = (options.text ? await response.text() : await response.json()) as T;
    return { data, headers: response.headers };
  }
}

async function errorDetail(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { message?: unknown; error?: unknown };
    return JSON.stringify(body.message ?? body.error ?? body);
  } catch {
    return response.statusText;
  }
}
