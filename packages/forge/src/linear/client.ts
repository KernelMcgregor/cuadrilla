// A small client for Linear's GraphQL API: one POST per operation through a plain `fetch`, so
// tests answer from recorded responses (ADR 0003). The key goes into the header and nowhere else.

export class LinearError extends Error {
  override readonly name = "LinearError";

  /** `status` is the HTTP status, or 200 when the request succeeded but the operation failed.
   *  `codes` are the errors' `extensions.code`, such as `RATELIMITED`. */
  constructor(
    readonly status: number,
    operation: string,
    detail: string,
    readonly codes: string[] = [],
  ) {
    super(`Linear ${operation}: ${detail}`);
  }
}

interface GraphQLError {
  message?: string;
  extensions?: { code?: string; userPresentableMessage?: string };
}

interface GraphQLResponse<T> {
  data?: T | null;
  errors?: GraphQLError[];
}

export class LinearClient {
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly fetchFn: typeof fetch = fetch,
    /** Sees every answer's headers, which say what is left of the rate limit. */
    private readonly observe: (headers: Headers) => void = () => {},
  ) {}

  /** Runs `query`, whose operation is named `operation`, and returns its data. */
  async query<T>(operation: string, query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await this.fetchFn(this.url, {
      method: "POST",
      headers: {
        // A personal API key goes in as is; Linear wants no `Bearer` before it.
        authorization: this.token,
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });
    this.observe(response.headers);
    const body = (await response.json().catch(() => ({}))) as GraphQLResponse<T>;
    if (!response.ok || body.errors?.length || !body.data) {
      const codes = (body.errors ?? []).flatMap((e) => (e.extensions?.code ? [e.extensions.code] : []));
      throw new LinearError(response.status, operation, detail(body.errors) ?? response.statusText, codes);
    }
    return body.data;
  }
}

function detail(errors: GraphQLError[] | undefined): string | undefined {
  const messages = (errors ?? []).map((e) => e.extensions?.userPresentableMessage ?? e.message).filter(Boolean);
  return messages.length > 0 ? messages.join("; ") : undefined;
}
