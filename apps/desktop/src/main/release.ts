// The check for a newer release (#83): openfleet ships as this app, attached to a GitHub
// Release of its repository. The app compares its version with the latest release, as
// `openfleet version --check` does (services/agentd/src/agentd/core/upgrade.py), and says when
// a newer one exists, with a link. Nothing is downloaded or installed: automatic updates wait
// for signing (#68). Fetching is injected, so the tests run without the network.

export const PROJECT_URL = "https://github.com/KernelMcgregor/openfleet"; // pyproject's Homepage
export const RELEASES = `${PROJECT_URL}/releases`;
export const LATEST_URL = `https://api.github.com/repos/${new URL(PROJECT_URL).pathname.slice(1)}/releases/latest`;
/** A fixed word, as the service sends: no version, platform or anything else. */
export const USER_AGENT = "openfleet";
export const TIMEOUT_MS = 10_000;
export const READ_LIMIT = 512 * 1024; // bytes of GitHub's answer at most

export type ReleaseStatus =
  | { state: "idle" }
  | { state: "checking" }
  /** `newer`, `current` or `ahead` of the latest release, `unknown`: this version isn't one. */
  | {
      state: "newer" | "current" | "ahead" | "unknown";
      installed: string;
      latest: string;
      url: string;
    }
  /** GitHub knows no release yet (its 404). */
  | { state: "unreleased"; installed: string; url: string }
  | { state: "error"; error: string };

export interface Reply {
  status: number;
  /** The body, at most READ_LIMIT + 1 bytes of it. */
  text(): Promise<string>;
}

export interface ReleaseDeps {
  /** GET the URL with these headers, following no redirect, within the timeout. */
  get(url: string, headers: Record<string, string>, timeoutMs: number): Promise<Reply>;
}

// The plain forms of PEP 440, as the service reads them (upgrade.RELEASE).
const RELEASE = new RegExp(
  "^v?(?<release>\\d+(?:\\.\\d+)*)" +
    "(?:[-_.]?(?<pre>alpha|beta|preview|pre|rc|a|b|c)[-_.]?(?<preN>\\d*))?" +
    "(?:-(?<postImplicit>\\d+)|[-_.]?(?:post|rev|r)[-_.]?(?<postN>\\d*))?" +
    "(?:[-_.]?dev[-_.]?(?<devN>\\d*))?" +
    "(?:\\+[a-z0-9]+(?:[-_.][a-z0-9]+)*)?$",
  "i",
);
const PRE_RANK: Record<string, number> = {
  a: 0,
  alpha: 0,
  b: 1,
  beta: 1,
  rc: 2,
  c: 2,
  pre: 2,
  preview: 2,
};
const FINAL = 3;

export interface ReleaseKey {
  /** The release numbers, without trailing zeros. */
  numbers: number[];
  /** Pre-release phase and number, post-release number, dev flag and number. */
  rest: number[];
}

/** How versions are compared, as the service does: release numbers (trailing zeros don't
 *  count), then dev < a < b < rc < final < post, each with its number; a `+local` part is
 *  ignored. null: not such a version. */
export function releaseKey(version: string): ReleaseKey | null {
  const match = RELEASE.exec(version.trim());
  if (!match?.groups) return null;
  const g = match.groups;
  const numbers = g.release.split(".").map(Number);
  while (numbers.length > 1 && numbers.at(-1) === 0) numbers.pop();
  const hasPost = g.postImplicit !== undefined || g.postN !== undefined;
  const hasDev = g.devN !== undefined;
  let pre: number[];
  if (g.pre) pre = [PRE_RANK[g.pre.toLowerCase()], Number(g.preN || 0)];
  else if (hasDev && !hasPost) pre = [-1, 0]; // `1.0.dev1` comes before `1.0a1`
  else pre = [FINAL, 0];
  const post = hasPost ? Number(g.postImplicit || g.postN || 0) : -1;
  const dev = hasDev ? [0, Number(g.devN || 0)] : [1, 0];
  return { numbers, rest: [...pre, post, ...dev] };
}

function compareLists(x: number[], y: number[]): number {
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const [a, b] = [x[i] ?? 0, y[i] ?? 0];
    if (a !== b) return a < b ? -1 : 1;
  }
  return 0;
}

/** -1, 0 or 1 as `a` is older than, the same as or newer than `b`. */
export function compareKeys(a: ReleaseKey, b: ReleaseKey): number {
  return compareLists(a.numbers, b.numbers) || compareLists(a.rest, b.rest);
}

/** The release's own page when GitHub names one of this repository's, else RELEASES. */
export function releasePage(answer: Record<string, unknown>): string {
  const page = answer.html_url;
  return typeof page === "string" && page.startsWith(`${RELEASES}/`) ? page : RELEASES;
}

/** Whether `url` may be opened from the notice: the Releases page or one under it. */
export function isReleasePage(url: unknown): url is string {
  return typeof url === "string" && (url === RELEASES || url.startsWith(`${RELEASES}/`));
}

/** Ask GitHub for the latest release and compare it with `installed`. A failure is a
 *  thrown Error with a one-line reason. */
export async function checkRelease(deps: ReleaseDeps, installed: string): Promise<ReleaseStatus> {
  let reply: Reply;
  try {
    reply = await deps.get(LATEST_URL, { "User-Agent": USER_AGENT }, TIMEOUT_MS);
  } catch (error) {
    throw new Error(`could not reach GitHub: ${error instanceof Error ? error.message : error}`);
  }
  if (reply.status === 404) return { state: "unreleased", installed, url: RELEASES };
  if (reply.status >= 300 && reply.status < 400) {
    throw new Error(`GitHub answered with a redirect (HTTP ${reply.status})`);
  }
  if (reply.status < 200 || reply.status >= 300) {
    throw new Error(`GitHub answered HTTP ${reply.status}`);
  }
  const body = await reply.text();
  if (body.length > READ_LIMIT) {
    throw new Error(`GitHub's answer was not understood: it is larger than ${READ_LIMIT} bytes`);
  }
  let answer: unknown;
  try {
    answer = JSON.parse(body);
  } catch {
    answer = null;
  }
  const record =
    typeof answer === "object" && answer !== null && !Array.isArray(answer)
      ? (answer as Record<string, unknown>)
      : {};
  const tag = record.tag_name;
  const key = typeof tag === "string" ? releaseKey(tag) : null;
  if (typeof tag !== "string" || key === null) {
    throw new Error("GitHub's answer was not understood: no release version in it");
  }
  const latest = tag.trim().replace(/^[vV]/, "");
  const mine = releaseKey(installed);
  const url = releasePage(record);
  if (mine === null || installed.endsWith("+unknown")) {
    return { state: "unknown", installed, latest, url };
  }
  const order = compareKeys(key, mine);
  return { state: order > 0 ? "newer" : order === 0 ? "current" : "ahead", installed, latest, url };
}

/** The last check's result, for the windows, and one check at a time. */
export class ReleaseChecker {
  private status: ReleaseStatus = { state: "idle" };
  private running: Promise<ReleaseStatus> | null = null;
  private readonly listeners = new Set<(status: ReleaseStatus) => void>();

  constructor(
    private readonly deps: ReleaseDeps,
    private readonly installed: string,
  ) {}

  get current(): ReleaseStatus {
    return this.status;
  }

  onStatus(listener: (status: ReleaseStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Check now, unless a check is running: then its result. */
  check(): Promise<ReleaseStatus> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<ReleaseStatus> {
    this.set({ state: "checking" });
    try {
      this.set(await checkRelease(this.deps, this.installed));
    } catch (error) {
      this.set({ state: "error", error: error instanceof Error ? error.message : String(error) });
    }
    return this.status;
  }

  private set(status: ReleaseStatus): void {
    this.status = status;
    for (const listener of this.listeners) listener(status);
  }
}

/** What "Check for Updates…" says about a check's result: a message, and the page to offer. */
export function describeRelease(status: ReleaseStatus): { message: string; url: string | null } {
  switch (status.state) {
    case "newer":
      return {
        message: `openfleet ${status.latest} is out (you have ${status.installed}).`,
        url: status.url,
      };
    case "current":
      return { message: `openfleet ${status.installed} is the latest release.`, url: null };
    case "ahead":
      return {
        message: `openfleet ${status.installed} is newer than the latest release (${status.latest}).`,
        url: null,
      };
    case "unknown":
      return {
        message: `The latest release is ${status.latest}; this app's version (${status.installed}) is not known.`,
        url: status.url,
      };
    case "unreleased":
      return { message: "openfleet has no release yet.", url: null };
    case "error":
      return { message: `Could not check for updates: ${status.error}.`, url: null };
    default:
      return { message: "Checking for updates…", url: null };
  }
}

/** Whether the app asks at launch: only when packaged, and not when turned off. */
export function checksAtLaunch(env: Record<string, string | undefined>, packaged: boolean): boolean {
  return packaged && env.OPENFLEET_UPDATE_CHECK !== "off";
}
