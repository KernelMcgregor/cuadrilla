// Linear as a read-only source of issues for Assign to agent (issue #24, ADR 0003). It is not a
// Forge: Linear issues belong to a team, not a repository, are named by identifiers such as
// `ENG-123`, and openfleet only reads them. Linear's agent mode needs a public webhook, so it is
// out of scope.

import { ForgeAuthError } from "../auth.js";
import type { IssueQuery, User } from "../types.js";
import { LinearClient } from "./client.js";
import * as map from "./map.js";

export interface LinearIssueSourceOptions {
  /** A personal API key, from Linear's settings under Security & access. */
  token: string;
  /** The GraphQL endpoint; tests and proxies replace it. */
  url?: string;
  /** Replaces the global `fetch`; tests pass one that answers from recorded responses. */
  fetch?: typeof fetch;
}

const DEFAULT_LIMIT = 100;
const PAGE = 100;

const ISSUE_FIELDS = `
  identifier title description url createdAt updatedAt
  state { type }
  creator { displayName url app }
  assignee { displayName url app }
  labels { nodes { name color } }
  projectMilestone { name }
`;

const LIST_ISSUES = `query ListIssues($filter: IssueFilter, $first: Int!, $after: String) {
  issues(filter: $filter, first: $first, after: $after, orderBy: updatedAt) {
    nodes { ${ISSUE_FIELDS} }
    pageInfo { hasNextPage endCursor }
  }
}`;

const GET_ISSUE = `query GetIssue($id: String!) {
  issue(id: $id) { ${ISSUE_FIELDS} }
}`;

// An inverse relation of type `blocks` is another issue that blocks this one. One page of 250
// relations, Linear's largest, is read; an issue with more would lose the blockers past it.
const ISSUE_BLOCKERS = `query IssueBlockers($id: String!) {
  issue(id: $id) {
    inverseRelations(first: 250) { nodes { type issue { identifier state { type } } } }
  }
}`;

const VIEWER = `query Viewer {
  viewer { displayName url app }
}`;

interface ListResponse {
  issues: { nodes: map.RawIssue[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
}

export class LinearIssueSource {
  private readonly api: LinearClient;

  constructor(options: LinearIssueSourceOptions) {
    this.api = new LinearClient(options.url ?? "https://api.linear.app/graphql", options.token, options.fetch);
  }

  /** Signs in with the key in `LINEAR_API_KEY`; Linear has no CLI sign-in to read one from. */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): LinearIssueSource {
    const token = env.LINEAR_API_KEY?.trim();
    if (!token) {
      throw new ForgeAuthError(
        "No Linear API key. Create a personal API key in Linear's settings and set LINEAR_API_KEY.",
      );
    }
    return new LinearIssueSource({ token });
  }

  /** A team's issues, newest update first; `team` is the team's key, such as `ENG`. */
  async listIssues(team: string, query: IssueQuery = {}): Promise<map.LinearIssue[]> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const filter = issueFilter(team, query);
    const issues: map.LinearIssue[] = [];
    let after: string | null = null;
    while (issues.length < limit) {
      const { issues: page }: ListResponse = await this.api.query<ListResponse>("ListIssues", LIST_ISSUES, {
        filter,
        first: Math.min(PAGE, limit),
        after,
      });
      issues.push(...page.nodes.map(map.issue));
      if (!page.pageInfo.hasNextPage || !page.pageInfo.endCursor) {
        break;
      }
      after = page.pageInfo.endCursor;
    }
    return issues.slice(0, limit);
  }

  /** One issue by its identifier, such as `ENG-123`. */
  async getIssue(identifier: string): Promise<map.LinearIssue> {
    const { issue } = await this.api.query<{ issue: map.RawIssue }>("GetIssue", GET_ISSUE, { id: identifier });
    return map.issue(issue);
  }

  /** The identifiers of the open issues that block this one. */
  async listBlockers(identifier: string): Promise<string[]> {
    const { issue } = await this.api.query<{ issue: { inverseRelations: { nodes: map.RawRelation[] } } }>(
      "IssueBlockers",
      ISSUE_BLOCKERS,
      { id: identifier },
    );
    return issue.inverseRelations.nodes
      .filter((r) => r.type === "blocks" && map.state(r.issue.state.type) === "open")
      .map((r) => r.issue.identifier);
  }

  /** The key's user, named as issues name their assignees. */
  async currentUser(): Promise<User> {
    const { viewer } = await this.api.query<{ viewer: map.RawUser }>("Viewer", VIEWER, {});
    return map.user(viewer);
  }
}

function issueFilter(team: string, query: IssueQuery): Record<string, unknown> {
  const state = query.state ?? "open";
  return {
    team: { key: { eq: team } },
    ...(state === "open" && { state: { type: { nin: map.CLOSED_STATES } } }),
    ...(state === "closed" && { state: { type: { in: map.CLOSED_STATES } } }),
    // Every label must be on the issue, as on GitHub and GitLab.
    ...(query.labels?.length && { and: query.labels.map((name) => ({ labels: { some: { name: { eq: name } } } })) }),
    ...(query.assignee && { assignee: { displayName: { eq: query.assignee } } }),
  };
}
