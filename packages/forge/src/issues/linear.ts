// One Linear team's issues as a tracker (ADR 0015). Linear has no conditional requests, so a read
// costs a few requests whatever changed: the open issues a page of 50 at a time, one page of the
// closed ones changed last, and the team's workflow states. Every team names its own states; an
// issue's status is its state's name, and the board maps each team's names onto its columns.
// What is left of the rate limit comes in every answer's headers.

import { ForgeAuthError } from "../auth.js";
import { LinearClient, LinearError } from "../linear/client.js";
import { CLOSED_STATES, type RawStateType, type RawUser, user } from "../linear/map.js";
import type { Comment } from "../types.js";
import {
  type IssueTracker,
  matchStatus,
  type NewTrackedIssue,
  type Quota,
  type TrackedIssue,
  TrackerError,
  type TrackerList,
  TrackerRateLimitError,
  TrackerUnreachableError,
} from "./tracker.js";

export interface LinearTrackerOptions {
  /** A personal API key, from Linear's settings under Security & access. */
  token: string;
  /** The team's key, such as `ENG`. */
  team: string;
  /** The GraphQL endpoint; tests and proxies replace it. */
  url?: string;
  fetch?: typeof fetch;
  /** The clock, for a rate limit that names no time. */
  now?: () => number;
}

/** A workflow state of the team: its name is an issue's status, its type what kind it is. */
export interface LinearState {
  name: string;
  type: RawStateType;
}

/** Small enough that a page with its labels, sub-issues and links stays within Linear's limit on
 *  a query's complexity. */
const PAGE = 50;
/** Open issues are read up to this many pages. */
const MAX_PAGES = 20;
const MINUTE = 60_000;
/** Linear's board order: the kinds of state, then each kind's own order. */
const TYPES: RawStateType[] = ["triage", "backlog", "unstarted", "started", "completed", "canceled"];
const GITHUB_ISSUE = /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/[1-9]\d*$/;

export class LinearIssueTracker implements IssueTracker {
  readonly kind = "linear" as const;
  private readonly api: LinearClient;
  private readonly team: string;
  private readonly now: () => number;
  private teamId: string | null = null;
  private limit: Quota | null = null;
  private viewer: Promise<string> | null = null;

  constructor(options: LinearTrackerOptions) {
    this.team = options.team.trim().toUpperCase();
    this.now = options.now ?? Date.now;
    this.api = new LinearClient(
      options.url ?? "https://api.linear.app/graphql",
      options.token,
      options.fetch,
      (headers) => this.note(headers),
    );
  }

  // -- reading ----------------------------------------------------------------------------------

  /** The team's workflow states in Linear's order; read each time, so a new one shows. */
  states(): Promise<LinearState[]> {
    return this.guard("read the team's statuses", async () => {
      const { teams } = await this.api.query<TeamResponse>("TeamStates", TEAM_STATES, { key: this.team });
      const team = this.found(teams.nodes[0]);
      return team.states.nodes
        .toSorted((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type) || a.position - b.position)
        .map(({ name, type }) => ({ name, type }));
    });
  }

  async statuses(): Promise<string[]> {
    return (await this.states()).map((state) => state.name);
  }

  list(): Promise<TrackerList> {
    return this.guard("read the issues", async () => {
      const found = new Map<string, RawIssue>();
      const warnings: string[] = [];
      let after: string | null = null;
      for (let page = 1; ; page += 1) {
        // By creation, as GitHub's are: an issue changed meanwhile doesn't move between pages.
        const { issues }: IssuesResponse = await this.api.query<IssuesResponse>("TeamIssues", TEAM_ISSUES, {
          filter: this.filter("open"),
          first: PAGE,
          after,
          orderBy: "createdAt",
        });
        for (const issue of issues.nodes) found.set(issue.identifier, issue);
        if (!issues.pageInfo.hasNextPage || !issues.pageInfo.endCursor) break;
        if (page === MAX_PAGES) {
          warnings.push(`Only the newest ${MAX_PAGES * PAGE} open issues of the team are shown.`);
          break;
        }
        after = issues.pageInfo.endCursor;
      }
      const { issues: closed } = await this.api.query<IssuesResponse>("TeamIssues", TEAM_ISSUES, {
        filter: this.filter("closed"),
        first: PAGE,
        after: null,
        orderBy: "updatedAt",
      });
      for (const issue of closed.nodes) found.set(issue.identifier, issue);
      return { issues: [...found.values()].map((issue) => this.map(issue)), warnings };
    });
  }

  get(key: string): Promise<TrackedIssue> {
    return this.guard(`read ${key}`, async () => {
      const { issue } = await this.api.query<{ issue: RawIssue }>("GetIssue", GET_ISSUE, { id: this.own(key) });
      return this.map(issue);
    });
  }

  comments(key: string): Promise<Comment[]> {
    return this.guard(`read the comments of ${key}`, async () => {
      const comments: Comment[] = [];
      let after: string | null = null;
      do {
        const { issue }: CommentsResponse = await this.api.query<CommentsResponse>("IssueComments", ISSUE_COMMENTS, {
          id: this.own(key),
          after,
        });
        comments.push(...issue.comments.nodes.map(toComment));
        after = issue.comments.pageInfo.hasNextPage ? issue.comments.pageInfo.endCursor : null;
      } while (after !== null);
      return comments.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
    });
  }

  subIssues(key: string): Promise<TrackedIssue[]> {
    return this.guard(`read the sub-issues of ${key}`, async () => {
      const { issue } = await this.api.query<{ issue: { children: { nodes: RawIssue[] } } }>(
        "SubIssues",
        SUB_ISSUES,
        { id: this.own(key) },
      );
      // A sub-issue may be in another team, which is another tracker.
      return issue.children.nodes.filter((child) => child.team.key === this.team).map((child) => this.map(child));
    });
  }

  /** The display name of the key's user, as an assignee is named; asked once. */
  me(): Promise<string | null> {
    this.viewer ??= this.guard("read who is signed in", async () => {
      const { viewer } = await this.api.query<{ viewer: { displayName: string } }>("Viewer", VIEWER, {});
      return viewer.displayName;
    });
    const asked = this.viewer;
    // A failure is asked again next time.
    asked.catch(() => {
      if (this.viewer === asked) this.viewer = null;
    });
    return asked;
  }

  quota(): Quota | null {
    return this.limit !== null && this.limit.resetAt > this.now() ? this.limit : null;
  }

  // -- writing ----------------------------------------------------------------------------------

  create(issue: NewTrackedIssue): Promise<TrackedIssue> {
    return this.guard("create the issue", async () => {
      const teamId = await this.id();
      const labelIds = issue.labels?.length ? await this.labelIds(teamId, issue.labels) : [];
      const { issueCreate } = await this.api.query<{ issueCreate: { issue: RawIssue | null } }>(
        "CreateIssue",
        CREATE_ISSUE,
        {
          input: {
            teamId,
            title: issue.title,
            ...(issue.body !== undefined && { description: issue.body }),
            ...(labelIds.length > 0 && { labelIds }),
          },
        },
      );
      if (!issueCreate.issue) throw new TrackerError("Linear couldn't create the issue.");
      return this.map(issueCreate.issue);
    });
  }

  comment(key: string, body: string): Promise<Comment> {
    return this.guard(`comment on ${key}`, async () => {
      // A comment names its issue by Linear's own ID, not the identifier.
      const { issue } = await this.api.query<{ issue: { id: string } }>("IssueId", ISSUE_ID, { id: this.own(key) });
      const { commentCreate } = await this.api.query<{ commentCreate: { comment: RawComment | null } }>(
        "CreateComment",
        CREATE_COMMENT,
        { input: { issueId: issue.id, body } },
      );
      if (!commentCreate.comment) throw new TrackerError(`Linear couldn't comment on ${key}.`);
      return toComment(commentCreate.comment);
    });
  }

  setStatus(key: string, status: string): Promise<TrackedIssue> {
    return this.guard(`change the status of ${key}`, async () => {
      const id = this.own(key);
      const { teams } = await this.api.query<TeamResponse>("TeamStates", TEAM_STATES, { key: this.team });
      const states = this.found(teams.nodes[0]).states.nodes;
      const name = matchStatus(
        status,
        states.map((state) => state.name),
      );
      const { issueUpdate } = await this.api.query<{ issueUpdate: { issue: RawIssue | null } }>(
        "SetState",
        SET_STATE,
        { id, input: { stateId: states.find((state) => state.name === name)!.id } },
      );
      if (!issueUpdate.issue) throw new TrackerError(`Linear couldn't change the status of ${key}.`);
      return this.map(issueUpdate.issue);
    });
  }

  // -- the team ---------------------------------------------------------------------------------

  private async id(): Promise<string> {
    if (this.teamId === null) {
      const { teams } = await this.api.query<TeamResponse>("TeamStates", TEAM_STATES, { key: this.team });
      this.teamId = this.found(teams.nodes[0]).id;
    }
    return this.teamId;
  }

  private found(team: RawTeam | undefined): RawTeam {
    if (!team) throw new TrackerError(`Linear has no team ${this.team}, or the API key can't see it.`);
    this.teamId = team.id;
    return team;
  }

  /** The IDs of the labels named, the team's own or the workspace's. */
  private async labelIds(teamId: string, names: string[]): Promise<string[]> {
    const { issueLabels } = await this.api.query<{ issueLabels: { nodes: { id: string; name: string }[] } }>(
      "TeamLabels",
      TEAM_LABELS,
      { team: teamId },
    );
    const byName = new Map(issueLabels.nodes.map((label) => [label.name.toLowerCase(), label.id]));
    const missing = names.filter((name) => !byName.has(name.trim().toLowerCase()));
    if (missing.length > 0) {
      throw new TrackerError(`Team ${this.team} has no label ${missing.join(", ")}. Create it in Linear first.`);
    }
    return [...new Set(names.map((name) => byName.get(name.trim().toLowerCase())!))];
  }

  private filter(state: "open" | "closed"): Record<string, unknown> {
    return {
      team: { key: { eq: this.team } },
      state: { type: state === "open" ? { nin: CLOSED_STATES } : { in: CLOSED_STATES } },
    };
  }

  /** The key, checked to be one of this team's identifiers. */
  private own(key: string): string {
    const identifier = key.trim().toUpperCase();
    const match = /^([A-Z][A-Z0-9]{0,9})-[1-9]\d{0,8}$/.exec(identifier);
    if (match?.[1] !== this.team) throw new TrackerError(`${key} isn't an issue of the Linear team ${this.team}.`);
    return identifier;
  }

  // -- requests ---------------------------------------------------------------------------------

  private note(headers: Headers): void {
    const [remaining, limit, reset] = ["remaining", "limit", "reset"].map((name) =>
      Number(headers.get(`x-ratelimit-requests-${name}`) ?? Number.NaN),
    ) as [number, number, number];
    if (![remaining, limit, reset].every(Number.isFinite) || limit <= 0) return;
    // Linear gives the reset in milliseconds since the epoch; a number too small for that is
    // seconds, so that the pause near the limit holds either way.
    this.limit = { remaining, limit, resetAt: reset < 1e12 ? reset * 1000 : reset };
  }

  private async guard<T>(what: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw this.failure(what, error);
    }
  }

  /** The error in the tracker's words: Linear's own text stays out of it. */
  private failure(what: string, error: unknown): Error {
    if (error instanceof TrackerError || error instanceof ForgeAuthError) return error;
    // `fetch` throws when there is no answer at all.
    if (!(error instanceof LinearError)) {
      return new TrackerUnreachableError(`Linear can't be reached: couldn't ${what}.`);
    }
    if (error.codes.includes("RATELIMITED") || error.status === 429) {
      return new TrackerRateLimitError(
        `Linear's rate limit is used up: couldn't ${what}.`,
        this.quota()?.resetAt ?? this.now() + MINUTE,
      );
    }
    if (error.codes.includes("AUTHENTICATION_ERROR") || error.status === 401) {
      return new ForgeAuthError("Linear doesn't accept the API key. Create a new one in Linear's settings.");
    }
    if (error.codes.includes("FORBIDDEN") || error.status === 403) {
      return new TrackerError(`The Linear API key isn't allowed to ${what}.`);
    }
    if (error.status >= 500) return new TrackerUnreachableError(`Linear can't be reached: couldn't ${what}.`);
    return new TrackerError(`Linear couldn't ${what}.`);
  }

  // -- mapping ----------------------------------------------------------------------------------

  private map(raw: RawIssue): TrackedIssue {
    const children = raw.children.nodes;
    const links = raw.attachments.nodes.map((attachment) => attachment.url).filter((url) => GITHUB_ISSUE.test(url));
    return {
      key: raw.identifier,
      title: raw.title,
      body: raw.description ?? "",
      state: CLOSED_STATES.includes(raw.state.type) ? "closed" : "open",
      status: raw.state.name,
      labels: raw.labels.nodes.map((label) => label.name),
      // Linear has one assignee at most.
      assignees: raw.assignee ? [raw.assignee.displayName] : [],
      milestone: raw.projectMilestone?.name ?? null,
      parent: raw.parent?.team.key === this.team ? raw.parent.identifier : null,
      subIssues:
        children.length > 0
          ? { total: children.length, closed: children.filter((c) => CLOSED_STATES.includes(c.state.type)).length }
          : null,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      url: raw.url,
      ...(links.length > 0 && { links }),
    };
  }
}

function toComment(raw: RawComment): Comment {
  return { id: raw.id, author: user(raw.user), body: raw.body, createdAt: raw.createdAt, url: raw.url };
}

interface RawTeam {
  id: string;
  states: { nodes: { id: string; name: string; type: RawStateType; position: number }[] };
}

interface TeamResponse {
  teams: { nodes: RawTeam[] };
}

interface RawIssue {
  identifier: string;
  title: string;
  description: string | null;
  url: string;
  createdAt: string;
  updatedAt: string;
  team: { key: string };
  state: { name: string; type: RawStateType };
  assignee: { displayName: string } | null;
  labels: { nodes: { name: string }[] };
  projectMilestone: { name: string } | null;
  parent: { identifier: string; team: { key: string } } | null;
  children: { nodes: { state: { type: RawStateType } }[] };
  attachments: { nodes: { url: string }[] };
}

interface IssuesResponse {
  issues: { nodes: RawIssue[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
}

interface RawComment {
  id: string;
  body: string;
  createdAt: string;
  url: string;
  /** Null for an integration's comment. */
  user: RawUser | null;
}

interface CommentsResponse {
  issue: { comments: { nodes: RawComment[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } };
}

// Sub-issues past the first 50 aren't counted, nor links past the first 10.
const ISSUE_FIELDS = `
  identifier title description url createdAt updatedAt
  team { key }
  state { name type }
  assignee { displayName }
  labels(first: 20) { nodes { name } }
  projectMilestone { name }
  parent { identifier team { key } }
  children(first: 50) { nodes { state { type } } }
  attachments(first: 10) { nodes { url } }
`;

const TEAM_STATES = `query TeamStates($key: String!) {
  teams(filter: { key: { eq: $key } }, first: 1) {
    nodes { id states(first: 100) { nodes { id name type position } } }
  }
}`;

const TEAM_ISSUES = `query TeamIssues($filter: IssueFilter, $first: Int!, $after: String, $orderBy: PaginationOrderBy) {
  issues(filter: $filter, first: $first, after: $after, orderBy: $orderBy) {
    nodes { ${ISSUE_FIELDS} }
    pageInfo { hasNextPage endCursor }
  }
}`;

const GET_ISSUE = `query GetIssue($id: String!) {
  issue(id: $id) { ${ISSUE_FIELDS} }
}`;

const VIEWER = `query Viewer {
  viewer { displayName }
}`;

const ISSUE_ID = `query IssueId($id: String!) {
  issue(id: $id) { id }
}`;

const SUB_ISSUES = `query SubIssues($id: String!) {
  issue(id: $id) { children(first: 50) { nodes { ${ISSUE_FIELDS} } } }
}`;

const ISSUE_COMMENTS = `query IssueComments($id: String!, $after: String) {
  issue(id: $id) {
    comments(first: 100, after: $after) {
      nodes { id body createdAt url user { displayName url app } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

const TEAM_LABELS = `query TeamLabels($team: ID!) {
  issueLabels(filter: { or: [{ team: { id: { eq: $team } } }, { team: { null: true } }] }, first: 250) {
    nodes { id name }
  }
}`;

const CREATE_ISSUE = `mutation CreateIssue($input: IssueCreateInput!) {
  issueCreate(input: $input) { issue { ${ISSUE_FIELDS} } }
}`;

const CREATE_COMMENT = `mutation CreateComment($input: CommentCreateInput!) {
  commentCreate(input: $input) { comment { id body createdAt url user { displayName url app } } }
}`;

const SET_STATE = `mutation SetState($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) { issue { ${ISSUE_FIELDS} } }
}`;
