// A `fetch` that answers from recorded exchanges and throws on anything else, so adapter tests
// never reach a live API. Each recording answers once; `assertAllUsed` fails on one left over.

import { readFileSync } from "node:fs";

export interface Recording {
  method: string;
  /** Path relative to the API's base URL, without the query. */
  path: string;
  /** Query parameters the request must carry, exactly. */
  query?: Record<string, string>;
  /** Fields the JSON request body must contain (a subset match). */
  body?: unknown;
  /** For GraphQL: the operation name the query must declare. */
  operation?: string;
  /** Request headers the request must carry, such as `if-none-match`. */
  requestHeaders?: Record<string, string>;
  /** The media type the request must ask for; JSON when absent. */
  accept?: string;
  status?: number;
  contentType?: string;
  /** Response headers besides the content type, such as GitLab's `x-next-page`. */
  headers?: Record<string, string>;
  response?: unknown;
}

export interface FakeFetch {
  fetch: typeof fetch;
  requests: { method: string; url: string; headers: Headers; body: unknown }[];
  assertAllUsed(): void;
}

/** One scenario's recordings from a fixture file of `{ "<scenario>": Recording[] }`. */
export function loadRecordings(url: URL, scenario: string): Recording[] {
  const scenarios = JSON.parse(readFileSync(url, "utf8")) as Record<string, Recording[]>;
  const recordings = scenarios[scenario];
  if (!recordings) {
    throw new Error(`No scenario ${scenario} in ${url.pathname}`);
  }
  return recordings;
}

export function fakeFetch(baseUrl: string, recordings: Recording[]): FakeFetch {
  const pending = [...recordings];
  const requests: FakeFetch["requests"] = [];

  const fake = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    const headers = new Headers(init?.headers);
    requests.push({ method, url: url.href, headers, body });

    if (!url.href.startsWith(baseUrl)) {
      throw new Error(`Unrecorded host: ${method} ${url.href}`);
    }
    const path = url.pathname.slice(new URL(baseUrl).pathname.replace(/\/$/, "").length);
    const query = Object.fromEntries(url.searchParams);
    const accept = headers.get("accept") ?? "";

    const index = pending.findIndex(
      (r) =>
        r.method === method &&
        r.path === path &&
        (r.accept === undefined ? accept.includes("json") : accept === r.accept) &&
        sameQuery(r.query ?? {}, query) &&
        Object.entries(r.requestHeaders ?? {}).every(([name, value]) => headers.get(name) === value) &&
        (r.body === undefined || contains(body, r.body)) &&
        (r.operation === undefined || declares(body, r.operation)),
    );
    if (index === -1) {
      throw new Error(`Unrecorded request: ${method} ${path}${url.search} ${JSON.stringify(body) ?? ""}`);
    }
    const [recording] = pending.splice(index, 1) as [Recording];

    const status = recording.status ?? 200;
    const contentType = recording.contentType ?? "application/json; charset=utf-8";
    const text =
      typeof recording.response === "string" ? recording.response : JSON.stringify(recording.response ?? null);
    const response =
      status === 204 || status === 304
        ? new Response(null, { status, headers: { ...recording.headers } })
        : new Response(text, { status, headers: { ...recording.headers, "content-type": contentType } });
    // A real fetch sets the URL it answered; Octokit's paginator reads it.
    Object.defineProperty(response, "url", { value: url.href });
    return response;
  };

  return {
    fetch: fake as typeof fetch,
    requests,
    assertAllUsed() {
      if (pending.length > 0) {
        throw new Error(`Unused recordings: ${pending.map((r) => `${r.method} ${r.path}`).join(", ")}`);
      }
    },
  };
}

function sameQuery(expected: Record<string, string>, actual: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  return [...keys].every((key) => expected[key] === actual[key]);
}

function contains(actual: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== "object") {
    return actual === expected;
  }
  if (actual === null || typeof actual !== "object") {
    return false;
  }
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => contains(actual[i], e))
    );
  }
  return Object.entries(expected).every(([key, value]) => contains((actual as Record<string, unknown>)[key], value));
}

function declares(body: unknown, operation: string): boolean {
  const query = (body as { query?: unknown } | undefined)?.query;
  return typeof query === "string" && new RegExp(`\\b(query|mutation)\\s+${operation}\\b`).test(query);
}
