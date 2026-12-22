// The last answer to each GET with its ETag. Asked again with that tag, GitHub answers 304 Not
// Modified when nothing changed, which doesn't count against the rate limit. One is kept per
// host for the app's life, since a Forge is made anew at each sign-in.

export interface KeptResponse {
  status: number;
  url: string;
  headers: Record<string, string | number | undefined>;
  data: unknown;
}

const MAX_RESPONSES = 300;
/** Longer texts (a large diff) are read whole each time rather than held in memory. */
const MAX_TEXT = 512 * 1024;

export class ResponseCache {
  private readonly kept = new Map<string, KeptResponse>();

  constructor(private readonly max = MAX_RESPONSES) {}

  /** A copy of the kept response, its ETag among the headers: Octokit's paginator changes the one it is given. */
  read(key: string): KeptResponse | null {
    const found = this.kept.get(key);
    if (found === undefined) return null;
    this.kept.delete(key);
    this.kept.set(key, found); // the one used last goes last
    return structuredClone(found);
  }

  keep(key: string, response: KeptResponse): void {
    const { etag } = response.headers;
    this.kept.delete(key);
    if (typeof etag !== "string") return;
    if (typeof response.data === "string" && response.data.length > MAX_TEXT) return;
    const { status, url, headers, data } = response;
    this.kept.set(key, structuredClone({ status, url, headers, data }));
    if (this.kept.size > this.max) this.kept.delete(this.kept.keys().next().value!);
  }
}
