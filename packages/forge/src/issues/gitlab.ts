// A GitLab project's issues, as far as a lead's `issue_action` needs them (ADR 0043): it finds,
// files and changes them. They aren't a tracker of the board. GitLab has sub-issues and "blocked
// by" only on some plans, so it has no sub-issues here, and a refused blocker is no failure.

import { ForgeAuthError } from "../auth.js";
import { GitLabClient, GitLabError } from "../gitlab/client.js";
import * as raw from "../gitlab/map.js";
import { ForgeRateLimitError } from "../rateLimit.js";
import type { Comment, Issue, RepoRef } from "../types.js";
import {
  type IssueChange,
  type IssueWriter,
  type NewTrackedIssue,
  type SourceAbout,
  type TrackedIssue,
  TrackerError,
  TrackerRateLimitError,
  TrackerUnreachableError,
} from "./tracker.js";

export interface GitLabIssuesOptions {
  token: string;
  repo: RepoRef;
  /** The API's base URL; a self-managed instance's is `https://<host>/api/v4`. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

const LISTED = 500;
/** What GitLab answers where the plan or the version has no such link. */
const NO_LINK = [400, 403, 404];

interface RawProject {
  visibility: "private" | "internal" | "public";
  issues_enabled?: boolean;
  issues_access_level?: "disabled" | "private" | "enabled";
}

export class GitLabIssues implements IssueWriter {
  private readonly api: GitLabClient;
  private readonly project: string;

  constructor(options: GitLabIssuesOptions) {
    this.api = new GitLabClient(options.baseUrl ?? "https://gitlab.com/api/v4", options.token, options.fetch);
    this.project = `/projects/${encodeURIComponent(`${options.repo.owner}/${options.repo.name}`)}`;
  }

  about(): Promise<SourceAbout> {
    return this.guard("read the project", async () => {
      const project = await this.api.request<RawProject>("GET", this.project);
      const labels = await this.api.list<{ name: string }>(`${this.project}/labels`);
      const level = project.issues_access_level ?? (project.issues_enabled === false ? "disabled" : "enabled");
      return {
        public: project.visibility === "public" && level !== "private",
        enabled: level !== "disabled",
        labels: labels.map(({ name }) => name),
      };
    });
  }

  /** The newest issues, open and closed. */
  list(): Promise<TrackedIssue[]> {
    return this.guard("read the issues", async () =>
      (await this.api.list<raw.RawIssue>(`${this.project}/issues`, { with_labels_details: true }, LISTED)).map(issue),
    );
  }

  get(key: string): Promise<TrackedIssue> {
    return this.guard(`read #${key}`, async () => issue(await this.api.request("GET", this.path(key))));
  }

  comments(key: string): Promise<Comment[]> {
    return this.guard(`read the comments of #${key}`, async () => {
      const notes = await this.api.list<raw.RawNote>(`${this.path(key)}/notes`, { sort: "asc", order_by: "created_at" });
      const { url } = await this.get(key);
      // System notes record events, such as a label's change.
      return notes.filter((note) => !note.system).map((note) => raw.note(note, url ?? "", nobody));
    });
  }

  create({ title, body, labels }: NewTrackedIssue): Promise<TrackedIssue> {
    return this.guard("create the issue", async () =>
      issue(
        await this.api.request("POST", `${this.project}/issues`, {
          body: {
            title,
            ...(body !== undefined && { description: body }),
            ...(labels?.length && { labels: labels.join(",") }),
          },
        }),
      ),
    );
  }

  comment(key: string, body: string): Promise<Comment> {
    return this.guard(`comment on #${key}`, async () => {
      const { url } = await this.get(key); // first, so that a failed read follows no comment
      return raw.note(await this.api.request("POST", `${this.path(key)}/notes`, { body: { body } }), url ?? "", nobody);
    });
  }

  update(key: string, { title, body, addLabels, removeLabels, state }: IssueChange): Promise<TrackedIssue> {
    return this.guard(`change #${key}`, async () =>
      issue(
        await this.api.request("PUT", this.path(key), {
          body: {
            ...(title !== undefined && { title }),
            ...(body !== undefined && { description: body }),
            ...(addLabels?.length && { add_labels: addLabels.join(",") }),
            ...(removeLabels?.length && { remove_labels: removeLabels.join(",") }),
            ...(state !== undefined && { state_event: state === "closed" ? "close" : "reopen" }),
          },
        }),
      ),
    );
  }

  addSubIssue(): Promise<boolean> {
    return Promise.resolve(false);
  }

  addBlocker(key: string, blocker: string): Promise<boolean> {
    return this.guard(`say that #${blocker} blocks #${key}`, async () => {
      const { id } = await this.api.request<{ id: number }>("GET", this.project);
      try {
        await this.api.request("POST", `${this.path(key)}/links`, {
          body: { target_project_id: id, target_issue_iid: number(blocker), link_type: "is_blocked_by" },
        });
        return true;
      } catch (error) {
        if (error instanceof GitLabError && NO_LINK.includes(error.status)) return false;
        throw error;
      }
    });
  }

  private path(key: string): string {
    return `${this.project}/issues/${number(key)}`;
  }

  /** The error in words for the user: GitLab's own text stays out of it. */
  private async guard<T>(what: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof TrackerError || error instanceof ForgeAuthError) throw error;
      if (error instanceof ForgeRateLimitError) {
        throw new TrackerRateLimitError(`GitLab's rate limit is used up: couldn't ${what}.`, error.resetAt);
      }
      // `fetch` throws when there is no answer at all.
      if (!(error instanceof GitLabError) || error.status >= 500) {
        throw new TrackerUnreachableError(`GitLab can't be reached: couldn't ${what}.`);
      }
      if (error.status === 401) {
        throw new ForgeAuthError("GitLab no longer accepts your sign-in. Sign in again with `glab auth login`.");
      }
      if (error.status === 403) throw new TrackerError(`Your GitLab sign-in isn't allowed to ${what}.`);
      if (error.status === 404) throw new TrackerError(`GitLab has nothing there: couldn't ${what}.`);
      throw new TrackerError(`GitLab couldn't ${what}.`);
    }
  }
}

const nobody: raw.BotCheck = () => false;

function number(key: string): number {
  if (!/^[1-9]\d{0,8}$/.test(key)) throw new TrackerError(`${key} isn't a GitLab issue's number.`);
  return Number(key);
}

function issue(from: raw.RawIssue): TrackedIssue {
  const { number: iid, author: _, labels, assignees, ...rest }: Issue = raw.issue(from, nobody);
  return {
    ...rest,
    key: String(iid),
    status: rest.state === "closed" ? "Closed" : "Open",
    labels: labels.map(({ name }) => name),
    assignees: assignees.map(({ login }) => login),
    parent: null,
    subIssues: null,
  };
}
