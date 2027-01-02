// GitHub's issues as a tracker (ADR 0015). REST for the issues, asked with the ETag of the last
// answer: a 304 costs nothing of the rate limit. Without a Project, an issue's status is open or
// closed. With one, it is the issue's value of a single-select field the user picked, which only
// GraphQL reads and writes.

import type { Octokit } from "@octokit/rest";

import { ForgeAuthError } from "../auth.js";
import { createOctokit, type GitHubOptions } from "../github/client.js";
import { comment as toComment, type issue as toIssue } from "../github/map.js";
import type { Comment, RepoRef } from "../types.js";
import {
  changedLabels,
  type IssueChange,
  type IssueTracker,
  matchStatus,
  type NewTrackedIssue,
  type ProjectField,
  type Quota,
  type SourceAbout,
  type TrackedIssue,
  TrackerError,
  type TrackerList,
  TrackerRateLimitError,
  TrackerUnreachableError,
} from "./tracker.js";

export interface GitHubTrackerOptions extends GitHubOptions {
  repo: RepoRef;
  /** The Project field whose value is an issue's status; without it, open or closed. */
  status?: { projectId: string; fieldId: string };
  /** The clock, for a rate limit that says how long to wait. */
  now?: () => number;
}

const PAGE = 100;
/** Open issues are read up to this many pages. */
const MAX_PAGES = 20;
const OPEN = "Open";
const CLOSED = "Closed";
const SCOPE_HINT = "Run `gh auth refresh --scopes project` to allow it.";

type RawIssue = Parameters<typeof toIssue>[0] & {
  pull_request?: unknown;
  sub_issues_summary?: { total: number; completed: number } | null;
  parent_issue_url?: string | null;
};

interface StatusField {
  id: string;
  name: string;
  options: { id: string; name: string }[];
}

export class GitHubIssueTracker implements IssueTracker {
  readonly kind = "github" as const;
  private readonly octokit: Octokit;
  private readonly repo: { owner: string; repo: string };
  private readonly now: () => number;
  /** GitHub Enterprise Server's is not below its REST API. */
  private readonly graphqlUrl: string;
  /** The last answer to each list request, with its ETag. */
  private readonly kept = new Map<string, { etag: string; issues: RawIssue[] }>();
  /** What is left of each of GitHub's limits: REST and GraphQL have their own. */
  private readonly quotas = new Map<string, Quota>();
  private login: Promise<string> | null = null;

  constructor(private readonly options: GitHubTrackerOptions) {
    this.octokit = createOctokit(options);
    this.repo = { owner: options.repo.owner, repo: options.repo.name };
    this.now = options.now ?? Date.now;
    this.graphqlUrl = options.baseUrl?.endsWith("/api/v3")
      ? options.baseUrl.replace(/v3$/, "graphql")
      : "/graphql";
  }

  // -- reading ----------------------------------------------------------------------------------

  async statuses(): Promise<string[]> {
    const field = await this.field();
    return field === null ? [OPEN, CLOSED] : field.options.map((option) => option.name);
  }

  list(): Promise<TrackerList> {
    return this.guard("read the issues", async () => {
      const found = new Map<number, RawIssue>();
      const warnings: string[] = [];
      for (let page = 1; ; page += 1) {
        // By creation, so that a change to one issue leaves the other pages as they were.
        const issues = await this.page({ state: "open", sort: "created", page });
        for (const issue of issues) found.set(issue.number, issue);
        if (issues.length < PAGE) break;
        if (page === MAX_PAGES) {
          warnings.push(`Only the newest ${MAX_PAGES * PAGE} open issues of the repository are shown.`);
          break;
        }
      }
      for (const issue of await this.page({ state: "closed", sort: "updated", page: 1 })) {
        found.set(issue.number, issue);
      }
      // GitHub lists pull requests as issues too.
      const issues = [...found.values()].filter((issue) => !issue.pull_request);
      if (!this.options.status) {
        return { issues: issues.map((issue) => this.map(issue, openOrClosed(issue))), warnings };
      }
      let statuses = new Map<number, string>();
      try {
        statuses = await this.projectStatuses();
      } catch (error) {
        const failure = this.failure("read the Project", error);
        // Without its statuses every issue would look unplaced: only what the user must mend is
        // worth showing the issues for.
        const later = [TrackerUnreachableError, TrackerRateLimitError, ForgeAuthError];
        if (later.some((kind) => failure instanceof kind)) throw failure;
        warnings.push(failure.message);
      }
      return { issues: issues.map((issue) => this.map(issue, statuses.get(issue.number) ?? null)), warnings };
    });
  }

  get(key: string): Promise<TrackedIssue> {
    return this.guard(`read #${key}`, async () => {
      const issue_number = numberOf(key);
      const { data, headers } = await this.octokit.rest.issues.get({ ...this.repo, issue_number });
      this.note(headers);
      const field = await this.field();
      if (field === null) return this.map(data, openOrClosed(data));
      return this.map(data, (await this.item(issue_number, field)).status);
    });
  }

  comments(key: string): Promise<Comment[]> {
    return this.guard(`read the comments of #${key}`, async () => {
      const data = await this.octokit.paginate(this.octokit.rest.issues.listComments, {
        ...this.repo,
        issue_number: numberOf(key),
        per_page: PAGE,
      });
      return data.map(toComment);
    });
  }

  subIssues(key: string): Promise<TrackedIssue[]> {
    return this.guard(`read the sub-issues of #${key}`, async () => {
      const data = (await this.octokit.paginate("GET /repos/{owner}/{repo}/issues/{issue_number}/sub_issues", {
        ...this.repo,
        issue_number: numberOf(key),
        per_page: PAGE,
      })) as RawIssue[];
      // A sub-issue may be in another repository, where its number means another issue here.
      const own = data.filter((issue) => this.isOwn(issue.html_url));
      const statuses = this.options.status ? await this.projectStatuses() : null;
      return own.map((issue) =>
        this.map(issue, statuses ? (statuses.get(issue.number) ?? null) : openOrClosed(issue)),
      );
    });
  }

  about(): Promise<SourceAbout> {
    return this.guard("read the repository", async () => {
      const { data, headers } = await this.octokit.rest.repos.get(this.repo);
      this.note(headers);
      const labels = await this.octokit.paginate(this.octokit.rest.issues.listLabelsForRepo, {
        ...this.repo,
        per_page: PAGE,
      });
      // An organization's internal repository is private too.
      return { public: !data.private, enabled: data.has_issues, labels: labels.map(({ name }) => name) };
    });
  }

  /** The login of the token's user; asked once. */
  me(): Promise<string | null> {
    this.login ??= this.guard("read who is signed in", async () => {
      const { data, headers } = await this.octokit.rest.users.getAuthenticated();
      this.note(headers);
      return data.login;
    });
    const asked = this.login;
    // A failure is asked again next time.
    asked.catch(() => {
      if (this.login === asked) this.login = null;
    });
    return asked;
  }

  /** The single-select fields of the Projects linked to the repo, to pick the status from. */
  projectFields(): Promise<ProjectField[]> {
    return this.guard("read the repository's Projects", async () => {
      const { repository } = await this.graphql<ProjectFieldsResponse>(PROJECT_FIELDS, {
        owner: this.repo.owner,
        name: this.repo.repo,
      });
      return repository.projectsV2.nodes.flatMap((project) =>
        project.fields.nodes
          .filter((field) => field.id !== undefined)
          .map((field) => ({
            projectId: project.id,
            project: project.title,
            fieldId: field.id!,
            field: field.name!,
            options: field.options!.map((option) => option.name),
          })),
      );
    });
  }

  /** The limit nearest its end. */
  quota(): Quota | null {
    let least: Quota | null = null;
    for (const quota of this.quotas.values()) {
      if (quota.resetAt <= this.now()) continue; // full again since
      if (least === null || quota.remaining / quota.limit < least.remaining / least.limit) least = quota;
    }
    return least;
  }

  // -- writing ----------------------------------------------------------------------------------

  create(issue: NewTrackedIssue): Promise<TrackedIssue> {
    return this.guard("create the issue", async () => {
      const { data, headers } = await this.octokit.rest.issues.create({ ...this.repo, ...issue });
      this.note(headers);
      return this.map(data, this.options.status ? null : OPEN);
    });
  }

  comment(key: string, body: string): Promise<Comment> {
    return this.guard(`comment on #${key}`, async () => {
      const { data, headers } = await this.octokit.rest.issues.createComment({
        ...this.repo,
        issue_number: numberOf(key),
        body,
      });
      this.note(headers);
      return toComment(data);
    });
  }

  update(key: string, change: IssueChange): Promise<TrackedIssue> {
    return this.guard(`change #${key}`, async () => {
      const issue_number = numberOf(key);
      const { title, body, state } = change;
      let labels: string[] | undefined;
      if (change.addLabels?.length || change.removeLabels?.length) {
        const { data } = await this.octokit.rest.issues.get({ ...this.repo, issue_number });
        labels = changedLabels(labelsOf(data), change);
      }
      const { data, headers } = await this.octokit.rest.issues.update({
        ...this.repo,
        issue_number,
        ...(title !== undefined && { title }),
        ...(body !== undefined && { body }),
        ...(labels !== undefined && { labels }),
        ...(state !== undefined && { state }),
      });
      this.note(headers);
      // A Project's status is read from it: closing the issue may have moved it there.
      // It is changed by then, so a failed read is no failure: the next read has its status.
      if (this.options.status) return this.get(key).catch(() => this.map(data, null));
      return this.map(data, openOrClosed(data));
    });
  }

  addSubIssue(parent: string, child: string): Promise<boolean> {
    return this.guard(`put #${child} under #${parent}`, async () => {
      await this.octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/sub_issues", {
        ...this.repo,
        issue_number: numberOf(parent),
        sub_issue_id: await this.idOf(child),
      });
      return true;
    });
  }

  addBlocker(key: string, blocker: string): Promise<boolean> {
    return this.guard(`say that #${blocker} blocks #${key}`, async () => {
      await this.octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/dependencies/blocked_by", {
        ...this.repo,
        issue_number: numberOf(key),
        issue_id: await this.idOf(blocker),
      });
      return true;
    });
  }

  /** GitHub links issues by their ID, which isn't their number. */
  private async idOf(key: string): Promise<number> {
    const { data } = await this.octokit.rest.issues.get({ ...this.repo, issue_number: numberOf(key) });
    return data.id;
  }

  setStatus(key: string, status: string): Promise<TrackedIssue> {
    return this.guard(`change the status of #${key}`, async () => {
      const issue_number = numberOf(key);
      const field = await this.field();
      if (field === null) {
        const state = matchStatus(status, [OPEN, CLOSED]) === CLOSED ? "closed" : "open";
        const { data, headers } = await this.octokit.rest.issues.update({ ...this.repo, issue_number, state });
        this.note(headers);
        return this.map(data, openOrClosed(data));
      }
      const name = matchStatus(
        status,
        field.options.map((option) => option.name),
      );
      const projectId = this.options.status!.projectId;
      const item = await this.item(issue_number, field);
      const itemId = item.itemId ?? (await this.addToProject(projectId, item.issueId));
      await this.graphql(SET_STATUS, {
        project: projectId,
        item: itemId,
        field: field.id,
        option: field.options.find((option) => option.name === name)!.id,
      });
      // Read after the write: a Project's own workflows may close the issue with it.
      const { data, headers } = await this.octokit.rest.issues.get({ ...this.repo, issue_number });
      this.note(headers);
      return this.map(data, name);
    });
  }

  // -- the Project ------------------------------------------------------------------------------

  /** The status field with its options now; null when the status is open or closed. */
  private field(): Promise<StatusField | null> {
    const status = this.options.status;
    if (!status) return Promise.resolve(null);
    return this.guard("read the Project's status field", async () => {
      const { node } = await this.graphql<{ node: Partial<StatusField> | null }>(STATUS_FIELD, {
        field: status.fieldId,
      });
      if (!node?.id || !node.name || !node.options) {
        throw new TrackerError("The Project field chosen for the status is gone. Choose another.");
      }
      return node as StatusField;
    });
  }

  /** Each issue's status in the Project, by number; those without one are left out. */
  private async projectStatuses(): Promise<Map<number, string>> {
    const field = (await this.field())!;
    const statuses = new Map<number, string>();
    let cursor: string | null = null;
    do {
      const { node }: ItemsResponse = await this.graphql<ItemsResponse>(PROJECT_ITEMS, {
        project: this.options.status!.projectId,
        field: field.name,
        cursor,
      });
      if (!node?.items) throw new TrackerError("The Project chosen for the status is gone. Choose another.");
      for (const { content, fieldValueByName } of node.items.nodes) {
        // A Project may hold several repositories' issues.
        if (content?.number === undefined || !fieldValueByName?.name) continue;
        if (content.repository!.nameWithOwner.toLowerCase() !== this.fullName()) continue;
        statuses.set(content.number, fieldValueByName.name);
      }
      cursor = node.items.pageInfo.hasNextPage ? node.items.pageInfo.endCursor : null;
    } while (cursor !== null);
    return statuses;
  }

  /** The issue in the Project: its item, absent until it is added, and its status. */
  private async item(
    number: number,
    field: StatusField,
  ): Promise<{ issueId: string; itemId: string | null; status: string | null }> {
    const { repository } = await this.graphql<IssueItemResponse>(ISSUE_ITEM, {
      owner: this.repo.owner,
      name: this.repo.repo,
      number,
      field: field.name,
    });
    const { id, projectItems } = repository.issue;
    const item = projectItems.nodes.find(({ project }) => project.id === this.options.status!.projectId);
    return { issueId: id, itemId: item?.id ?? null, status: item?.fieldValueByName?.name ?? null };
  }

  private async addToProject(project: string, issue: string): Promise<string> {
    const { addProjectV2ItemById } = await this.graphql<{ addProjectV2ItemById: { item: { id: string } } }>(
      ADD_ITEM,
      { project, issue },
    );
    return addProjectV2ItemById.item.id;
  }

  // -- requests ---------------------------------------------------------------------------------

  private async page(query: { state: "open" | "closed"; sort: "created" | "updated"; page: number }): Promise<RawIssue[]> {
    const key = `${query.state} ${query.page}`;
    const kept = this.kept.get(key);
    try {
      const { data, headers } = await this.octokit.request("GET /repos/{owner}/{repo}/issues", {
        ...this.repo,
        ...query,
        per_page: PAGE,
        ...(kept && { headers: { "if-none-match": kept.etag } }),
      });
      this.note(headers);
      const issues = data as RawIssue[];
      if (headers.etag) this.kept.set(key, { etag: headers.etag, issues });
      return issues;
    } catch (error) {
      if (kept && (error as { status?: number }).status === 304) {
        this.note(responseHeaders(error));
        return kept.issues;
      }
      throw error;
    }
  }

  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    // Through `request`, whose answer has the headers with what is left of the limit.
    const { data, headers } = await this.octokit.request(`POST ${this.graphqlUrl}`, { query, variables });
    this.note(headers);
    const answer = data as { data?: T; errors?: { type?: string }[] };
    if (answer.errors?.length) throw new GraphQLFailure(answer.errors.map((error) => error.type ?? ""));
    return answer.data as T;
  }

  private note(headers: Headers): void {
    const [remaining, limit, reset] = ["remaining", "limit", "reset"].map((name) =>
      Number(headers[`x-ratelimit-${name}`] ?? Number.NaN),
    ) as [number, number, number];
    if (![remaining, limit, reset].every(Number.isFinite) || limit <= 0) return;
    this.quotas.set(String(headers["x-ratelimit-resource"] ?? "core"), { remaining, limit, resetAt: reset * 1000 });
  }

  private async guard<T>(what: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw this.failure(what, error);
    }
  }

  /** The error in the tracker's words: GitHub's own text stays out of it. */
  private failure(what: string, error: unknown): Error {
    if (error instanceof TrackerError || error instanceof ForgeAuthError) return error;
    const headers = responseHeaders(error);
    this.note(headers);
    const limited = (retryAt: number) =>
      new TrackerRateLimitError(`GitHub's rate limit is used up: couldn't ${what}.`, retryAt);
    if (error instanceof GraphQLFailure) {
      if (error.types.includes("RATE_LIMITED")) {
        return limited(this.quotas.get("graphql")?.resetAt ?? this.now() + MINUTE);
      }
      if (error.types.includes("INSUFFICIENT_SCOPES")) {
        return new TrackerError(`Your GitHub sign-in can't use Projects. ${SCOPE_HINT}`);
      }
      return new TrackerError(`GitHub couldn't ${what}.`);
    }
    const status = (error as { status?: number }).status;
    if (status === 401) {
      return new ForgeAuthError("GitHub no longer accepts your sign-in. Sign in again with `gh auth login`.");
    }
    if (status === 403 || status === 429) {
      const wait = Number(headers["retry-after"] ?? Number.NaN);
      if (Number.isFinite(wait)) return limited(this.now() + wait * 1000);
      const reset = Number(headers["x-ratelimit-reset"] ?? Number.NaN);
      if (headers["x-ratelimit-remaining"] === "0" && Number.isFinite(reset)) return limited(reset * 1000);
      // GitHub asks for a minute's wait when a secondary limit names no time.
      if (status === 429 || /secondary rate limit/i.test(String((error as Error).message))) {
        return limited(this.now() + MINUTE);
      }
      return new TrackerError(`Your GitHub sign-in isn't allowed to ${what}.`);
    }
    if (status === 404 || status === 410) return new TrackerError(`GitHub has nothing there: couldn't ${what}.`);
    // Octokit gives a request that got no answer the status 500.
    if (status !== undefined && status >= 500) {
      return new TrackerUnreachableError(`GitHub can't be reached: couldn't ${what}.`);
    }
    return new TrackerError(`GitHub couldn't ${what}.`);
  }

  // -- mapping ----------------------------------------------------------------------------------

  private map(raw: RawIssue, status: string | null): TrackedIssue {
    const summary = raw.sub_issues_summary;
    const parent = raw.parent_issue_url ?? "";
    return {
      key: String(raw.number),
      title: raw.title,
      body: raw.body ?? "",
      state: raw.state === "closed" ? "closed" : "open",
      status,
      labels: labelsOf(raw),
      assignees: (raw.assignees ?? []).map((user) => user.login),
      milestone: raw.milestone?.title ?? null,
      parent: this.isOwn(parent) ? (/\/issues\/(\d+)$/.exec(parent)?.[1] ?? null) : null,
      subIssues: summary && summary.total > 0 ? { total: summary.total, closed: summary.completed } : null,
      createdAt: raw.created_at,
      updatedAt: raw.updated_at,
      url: raw.html_url,
    };
  }

  private fullName(): string {
    return `${this.repo.owner}/${this.repo.repo}`.toLowerCase();
  }

  /** Whether an issue's URL, on the site or the API, is in this repository. */
  private isOwn(url: string): boolean {
    return url.toLowerCase().includes(`/${this.fullName()}/issues/`);
  }
}

type Headers = Record<string, string | number | undefined>;

const MINUTE = 60_000;

/** The errors of a GraphQL answer, by type; their text stays here. */
class GraphQLFailure extends Error {
  constructor(readonly types: string[]) {
    super("GraphQL errors");
  }
}

function responseHeaders(error: unknown): Headers {
  return (error as { response?: { headers?: Headers } }).response?.headers ?? {};
}

const labelsOf = (issue: { labels: (string | { name?: string | null })[] }) =>
  issue.labels.map((label) => (typeof label === "string" ? label : (label.name ?? "")));

const openOrClosed = (issue: { state: string }) => (issue.state === "closed" ? CLOSED : OPEN);

function numberOf(key: string): number {
  if (!/^[1-9]\d{0,8}$/.test(key)) throw new TrackerError(`${key} isn't a GitHub issue's number.`);
  return Number(key);
}

interface ProjectFieldsResponse {
  repository: {
    projectsV2: {
      nodes: {
        id: string;
        title: string;
        /** A field of another type is an empty object. */
        fields: { nodes: Partial<StatusField>[] };
      }[];
    };
  };
}

interface ItemsResponse {
  node: {
    items?: {
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: {
        /** Empty for a pull request or a draft; null when the user may not see it. */
        content: { number?: number; repository?: { nameWithOwner: string } } | null;
        fieldValueByName: { name?: string } | null;
      }[];
    };
  } | null;
}

interface IssueItemResponse {
  repository: {
    issue: {
      id: string;
      projectItems: {
        nodes: { id: string; project: { id: string }; fieldValueByName: { name?: string } | null }[];
      };
    };
  };
}

const PROJECT_FIELDS = `query ProjectFields($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    projectsV2(first: 20) {
      nodes {
        id title
        fields(first: 50) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } }
      }
    }
  }
}`;

const STATUS_FIELD = `query StatusField($field: ID!) {
  node(id: $field) { ... on ProjectV2SingleSelectField { id name options { id name } } }
}`;

const PROJECT_ITEMS = `query ProjectItems($project: ID!, $field: String!, $cursor: String) {
  node(id: $project) {
    ... on ProjectV2 {
      items(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          content { ... on Issue { number repository { nameWithOwner } } }
          fieldValueByName(name: $field) { ... on ProjectV2ItemFieldSingleSelectValue { name } }
        }
      }
    }
  }
}`;

const ISSUE_ITEM = `query IssueItem($owner: String!, $name: String!, $number: Int!, $field: String!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      id
      projectItems(first: 50) {
        nodes {
          id
          project { id }
          fieldValueByName(name: $field) { ... on ProjectV2ItemFieldSingleSelectValue { name } }
        }
      }
    }
  }
}`;

const ADD_ITEM = `mutation AddItem($project: ID!, $issue: ID!) {
  addProjectV2ItemById(input: { projectId: $project, contentId: $issue }) { item { id } }
}`;

const SET_STATUS = `mutation SetStatus($project: ID!, $item: ID!, $field: ID!, $option: String!) {
  updateProjectV2ItemFieldValue(
    input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }
  ) { projectV2Item { id } }
}`;
