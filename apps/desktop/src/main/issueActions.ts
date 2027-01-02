// What a lead does with issues (#875, ADR 0043): it searches every source the project has, reads
// one issue, and files, edits, comments on, labels, closes or reopens issues. The service asks for
// it over issueBridge.ts: first to `look` (where it would go, whether that is public, what the issue
// is now), for the card, then to `act`. Whether a card was needed is the service's to say; an agent
// that asks by itself is held to that here as well, since its token reaches this far.

import {
  asUntrusted,
  ForgeAuthError,
  GitLabIssues,
  type IssueChange,
  type IssueWriter,
  matchLabels,
  type RepoRef,
  tokenFromCli,
  type TrackedIssue,
  TrackerError,
} from "@openfleet/forge";

import { CONCURRENCY, inBatches, parseRemote } from "./forge";
import type { GitRunner } from "./git";
import { issueLabel } from "./issueRules";
import { findRepos } from "./repos";
import type { IssueId } from "./trackers";

export type SourceKind = "github" | "gitlab" | "linear" | "local";

const HOSTS: Record<SourceKind, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  linear: "Linear",
  local: "this project's own issues",
};

/** One source of the project's issues, as actions use it. */
export interface Place {
  source: SourceKind;
  /** As an agent and the card name it: a repository, a team's key, or `local`. */
  name: string;
  /** What it is for everyone, such as `github.com/my-org/web`: a fork goes by the same name. */
  at: string;
  /** Its repository's directory, in a folder that holds several. */
  repo?: string;
  /** What else it goes by. */
  names: string[];
  /** You let agents change this source's statuses (Settings, Issues). */
  agentsSetStatus: boolean;
  writer: IssueWriter;
  list(): Promise<TrackedIssue[]>;
  /** Changes an issue; the board shows it at once. */
  write(work: (writer: IssueWriter) => Promise<TrackedIssue>): Promise<TrackedIssue>;
  /** Something else changed there: a link between issues. */
  changed(): void;
}

export type GitLabSource = IssueWriter & { list(): Promise<TrackedIssue[]> };

export interface ActionDeps {
  run: GitRunner;
  places(path: string): Promise<{ places: Place[]; problems: string[] }>;
  issueOf(path: string, chat: string[]): Promise<IssueId>;
  /** Signed in with the user's `glab`; throws `ForgeAuthError` without a sign-in. */
  gitlab(repo: RepoRef, host: string): Promise<GitLabSource>;
  /** Why the service would ask the owner first; null: it may go without a card. */
  asks(agent: string, action: string, source: SourceKind): Promise<string | null>;
}

interface Draft {
  title: string;
  body: string;
  labels: string[];
  /** The others of the same request that block it, by their number from 1. */
  blockedBy: number[];
}

interface Asked {
  action: string;
  where: string;
  issue: string;
  /** Null: as it is. */
  title: string | null;
  body: string | null;
  labels: string[];
  unlabel: string[];
  issues: Draft[];
  /** The place the owner saw (`Place.at`); null before they saw any. */
  at: string | null;
}

/** Where an action goes and what is there now: what the card shows, and is checked against. */
export interface Look {
  where: {
    source: SourceKind;
    name: string;
    host: string;
    at: string;
    public: boolean | null;
    /** The labels there are; null: any can be given. */
    labels: string[] | null;
  };
  /** The issue as it is; null for a new one. */
  issue: { label: string; title: string; body: string; labels: string[]; state: string; url: string | null } | null;
  /** The owner lets agents change statuses there. */
  agents_set_status: boolean;
}

export interface Done {
  done: { label: string; title: string; url: string | null; source: SourceKind; key: string; repo?: string }[];
  /** What could not be said in the source, or went into the text in place of a link. */
  notes: string[];
  /** Why it stopped before its end; null: it didn't. */
  failed: string | null;
}

const ACTIONS = ["create", "edit", "comment", "label", "close", "reopen"];
const FOUND = 10;
const LABELS = 100;
const COMMENTS = 30;
const EXCERPT = 200;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const texts = (value: unknown) => (Array.isArray(value) ? value.filter((each) => typeof each === "string") : []);

function parse(asked: Record<string, unknown>): Asked {
  const action = text(asked.action);
  if (!ACTIONS.includes(action)) throw new Error(`action must be one of: ${ACTIONS.join(", ")}`);
  const drafts = Array.isArray(asked.issues) ? (asked.issues as Record<string, unknown>[]) : [];
  return {
    action,
    where: text(asked.where).trim(),
    issue: text(asked.issue).trim(),
    title: typeof asked.title === "string" ? asked.title : null,
    body: typeof asked.body === "string" ? asked.body : null,
    labels: texts(asked.labels),
    unlabel: texts(asked.unlabel),
    at: typeof asked.at === "string" ? asked.at : null,
    issues: drafts.map((each) => ({
      title: text(each?.title),
      body: text(each?.body),
      labels: texts(each?.labels),
      blockedBy: Array.isArray(each?.blocked_by)
        ? each.blocked_by.filter((at) => Number.isInteger(at) && at >= 1 && at <= drafts.length)
        : [],
    })),
  };
}

const labelOf = (place: Place, key: string) => issueLabel(key, place.repo);
const told = (place: Place) =>
  place.source === "local" ? "local (this project's own)" : `${place.name} (${HOSTS[place.source]})`;

export class IssueActions {
  constructor(private readonly deps: ActionDeps) {}

  /** `chat`: the agent and those above it. */
  async run(
    path: string,
    chat: string[],
    asked: Record<string, unknown>,
    confirmed: boolean,
  ): Promise<unknown> {
    if (asked.do === "search") return this.search(path, text(asked.query), text(asked.where).trim());
    if (asked.do === "read") return this.read(path, chat, text(asked.issue).trim(), text(asked.where).trim());
    if (asked.do !== "look" && asked.do !== "act") throw new Error("do must be search, read, look or act");
    const request = parse(asked);
    const found = await this.look(path, chat, request);
    if (asked.do === "look") return found.look;
    if (!confirmed) {
      const { source, agentsSetStatus } = found.place;
      const status = ["close", "reopen"].includes(request.action) && source !== "local";
      const why = await this.deps.asks(chat[0] ?? "", request.action, source);
      // The setting for statuses is kept here, so the service's answer doesn't replace it.
      if (status ? !agentsSetStatus : why !== null) {
        throw new Error("the owner's OK is needed for this: use the issue_action tool, which asks them");
      }
    }
    return this.act(found.place, found.now, request);
  }

  // -- finding ----------------------------------------------------------------------------------

  private async search(path: string, query: string, where: string) {
    const { places, problems } = await this.places(path);
    const wanted = where === "" ? places : [pick(places, where)];
    const found = await inBatches(wanted, CONCURRENCY, async (place) => {
      try {
        const [about, issues] = await Promise.all([place.writer.about(), place.list()]);
        return {
          place,
          about,
          issues: rank(query, issues).slice(0, FOUND).map((issue) => ({
            issue: labelOf(place, issue.key),
            where: place.name,
            state: issue.state,
            labels: issue.labels,
            text: asUntrusted(
              `issue ${labelOf(place, issue.key)}`,
              `${issue.title}\n\n${issue.body.replace(/\s+/g, " ").trim().slice(0, EXCERPT)}`,
            ),
            url: issue.url,
          })),
        };
      } catch (error) {
        problems.push(`${told(place)} couldn't be searched: ${said(error)}`);
        return null;
      }
    });
    const read = found.filter((each) => each !== null);
    return {
      issues: read.flatMap(({ issues }) => issues),
      sources: read.map(({ place, about }) => ({
        where: place.name,
        host: HOSTS[place.source],
        public: about.public,
        issues_on: about.enabled,
        labels: about.labels?.slice(0, LABELS) ?? "any",
      })),
      problems,
    };
  }

  private async read(path: string, chat: string[], issue: string, where: string) {
    const { place, key } = await this.issue(path, chat, issue, where);
    const [found, comments] = await Promise.all([place.writer.get(key), place.writer.comments(key)]);
    const label = labelOf(place, key);
    return {
      issue: label,
      where: place.name,
      state: found.state,
      status: found.status,
      labels: found.labels,
      url: found.url,
      text: asUntrusted(`issue ${label}`, `${found.title}\n\n${found.body}`),
      comments: comments
        .slice(-COMMENTS)
        .map((each) => asUntrusted(`comment by ${each.author.login} on ${label}`, each.body)),
    };
  }

  private async places(path: string): Promise<{ places: Place[]; problems: string[] }> {
    const { places, problems } = await this.deps.places(path);
    const more = await this.gitlab(path);
    return {
      // cuadrilla's own last: a project with a tracker has its issues there.
      places: [
        ...places.filter(({ source }) => source !== "local"),
        ...more.places,
        ...places.filter(({ source }) => source === "local"),
      ],
      problems: [...problems, ...more.problems],
    };
  }

  /** The folder's repositories on GitLab, which the board doesn't show. */
  private async gitlab(path: string): Promise<{ places: Place[]; problems: string[] }> {
    const repos = await findRepos(path);
    const places = new Map<string, Place>();
    const problems = new Set<string>();
    const remotes = await inBatches(repos, CONCURRENCY, (repo) =>
      this.deps.run(["remote", "get-url", "origin"], repo.path).then(parseRemote, () => null),
    );
    for (const [at, remote] of remotes.entries()) {
      if (remote?.kind !== "gitlab") continue;
      const { owner, name } = remote.repo;
      const id = `${remote.host}/${owner}/${name}`.toLowerCase();
      if (places.has(id)) continue; // a worktree of it, or a second clone
      const single = repos.length === 1 && repos[0].path === path;
      const dir = repos[at].name;
      try {
        const writer = await this.deps.gitlab(remote.repo, remote.host);
        places.set(id, {
          source: "gitlab",
          name: single ? name : dir,
          at: id,
          ...(!single && { repo: dir }),
          names: [...new Set([single ? name : dir, "gitlab", name, `${owner}/${name}`.toLowerCase()])],
          agentsSetStatus: false, // there is no such setting for GitLab, so it always asks
          writer,
          list: () => writer.list(),
          write: (work) => work(writer),
          changed: () => {},
        });
      } catch (error) {
        problems.add(said(error));
      }
    }
    return { places: [...places.values()], problems: [...problems] };
  }

  /** The issue named, or without a name the one the chat works on. */
  private async issue(
    path: string,
    chat: string[],
    named: string,
    where: string,
  ): Promise<{ place: Place; key: string }> {
    const { places } = await this.places(path);
    if (named === "") {
      const { source, key, repo } = await this.deps.issueOf(path, chat);
      const place = places.find((each) => each.source === source && (repo === undefined || each.repo === repo));
      if (place === undefined) throw new Error(`${HOSTS[source]} can't be used now`);
      return { place, key };
    }
    const number = /^(?:(.*[^\s#])\s*)?#?([1-9]\d{0,8})$/.exec(named);
    const inRepo = number && (number[1] === undefined || named.includes("#"));
    if (inRepo) {
      const hosts = places.filter(({ source }) => source === "github" || source === "gitlab");
      const repo = number[1] ?? where;
      if (repo !== "") return { place: pick(hosts, repo), key: number[2] };
      if (hosts.length === 1) return { place: hosts[0], key: number[2] };
      throw new Error(
        hosts.length === 0
          ? "no repository of this project has its issues on GitHub or GitLab"
          : `#${number[2]} may be an issue of ${hosts.map(({ name }) => name).join(" or ")}; name its` +
              ` repository, as in ${hosts[0].name}#${number[2]}`,
      );
    }
    const key = named.toUpperCase();
    const [, prefix] = /^([A-Z][A-Z0-9]{0,9})-[1-9]\d{0,8}$/.exec(key) ?? [];
    // A local T-3 wins over a Linear team whose key is T, as on the board.
    const place =
      prefix === "T"
        ? places.find(({ source }) => source === "local")
        : places.find(({ source, name }) => source === "linear" && name === prefix);
    if (place === undefined) {
      throw new Error(`${named} isn't an issue here: write 12, web#12 (its repository), ENG-12 or T-12`);
    }
    return { place, key };
  }

  // -- what it would do -------------------------------------------------------------------------

  private async look(
    path: string,
    chat: string[],
    asked: Asked,
  ): Promise<{ place: Place; now: TrackedIssue | null; look: Look }> {
    const { place, key } =
      asked.action === "create"
        ? { place: pick((await this.places(path)).places, asked.where), key: null }
        : await this.issue(path, chat, asked.issue, asked.where);
    if (asked.at !== null && asked.at !== place.at) {
      throw new Error(`${place.name} is ${place.at} now, not ${asked.at}; nothing was changed`);
    }
    const about = await place.writer.about();
    if (!about.enabled) {
      throw new Error(`${told(place)} has its issues turned off; nothing was changed`);
    }
    const now = key === null ? null : await place.writer.get(key);
    if (about.labels !== null) {
      // Checked before anything is filed, so that no epic stops halfway for a label.
      for (const list of [asked.labels, asked.unlabel, ...asked.issues.map(({ labels }) => labels)]) {
        matchLabels(list, about.labels);
      }
    }
    if (now && asked.action === "close" && now.state === "closed") {
      throw new Error(`${labelOf(place, now.key)} is closed already`);
    }
    if (now && asked.action === "reopen" && now.state === "open") {
      throw new Error(`${labelOf(place, now.key)} is open already`);
    }
    return {
      place,
      now,
      look: {
        where: {
          source: place.source,
          name: place.name,
          host: HOSTS[place.source],
          at: place.at,
          public: about.public,
          labels: about.labels,
        },
        issue: now && {
          label: labelOf(place, now.key),
          title: now.title,
          body: now.body,
          labels: now.labels,
          state: now.state,
          url: now.url,
        },
        agents_set_status: place.agentsSetStatus,
      },
    };
  }

  // -- doing it ---------------------------------------------------------------------------------

  private async act(place: Place, now: TrackedIssue | null, asked: Asked): Promise<Done> {
    const shown = (issue: TrackedIssue, url = issue.url) => ({
      label: labelOf(place, issue.key),
      title: issue.title,
      url,
      source: place.source,
      key: issue.key,
      ...(place.repo !== undefined && { repo: place.repo }),
    });
    if (now === null) return this.file(place, asked, shown);
    const { key } = now;
    if (asked.action === "comment") {
      const { url } = await place.writer.comment(key, asked.body ?? "");
      place.changed();
      return { done: [shown(now, url ?? now.url)], notes: [], failed: null };
    }
    const known = (await place.writer.about()).labels;
    const match = (names: string[]) => (known === null ? names : matchLabels(names, known));
    const change: IssueChange =
      asked.action === "close" || asked.action === "reopen"
        ? { state: asked.action === "close" ? "closed" : "open" }
        : {
            ...(asked.action === "edit" && asked.title !== null && { title: asked.title }),
            ...(asked.action === "edit" && asked.body !== null && { body: asked.body }),
            addLabels: match(asked.labels),
            removeLabels: match(asked.unlabel),
          };
    return { done: [shown(await place.write((to) => to.update(key, change)))], notes: [], failed: null };
  }

  /** Files an issue; with `issues`, an epic with them under it. What was filed before something
   *  failed stays, and is told. */
  private async file(
    place: Place,
    asked: Asked,
    shown: (issue: TrackedIssue) => Done["done"][number],
  ): Promise<Done> {
    const known = (await place.writer.about()).labels;
    const create = ({ title, body, labels }: Pick<Draft, "title" | "body" | "labels">) =>
      place.write((to) =>
        to.create({ title, body, labels: known === null ? labels : matchLabels(labels, known) }),
      );
    const first = await create({ title: asked.title ?? "", body: asked.body ?? "", labels: asked.labels });
    const made: TrackedIssue[] = [];
    const notes: string[] = [];
    const result = (failed: string | null): Done => ({ done: [first, ...made].map((each) => shown(each)), notes, failed });
    const loose: TrackedIssue[] = []; // under no parent in the source
    /** A link that fails is told, and doesn't stop the rest. */
    const link = async (what: string, work: () => Promise<boolean>) => {
      try {
        return await work();
      } catch (error) {
        notes.push(`${what}: ${said(error)}`);
        return true; // not to be put into the text: it may be there
      }
    };
    for (const draft of asked.issues) {
      try {
        made.push(await create(draft));
      } catch (error) {
        place.changed();
        return result(
          `${said(error)} Filed ${made.length} of its ${asked.issues.length} issues; the rest and what blocks what are left.`,
        );
      }
      const child = made.at(-1)!;
      const under = `${labelOf(place, child.key)} isn't under ${labelOf(place, first.key)}`;
      if (!(await link(under, () => place.writer.addSubIssue(first.key, child.key)))) loose.push(child);
    }
    for (const [at, draft] of asked.issues.entries()) {
      const unsaid: string[] = [];
      for (const by of new Set(draft.blockedBy)) {
        const [key, blocker] = [made[at].key, made[by - 1].key];
        const what = `${labelOf(place, key)} isn't marked as blocked by ${labelOf(place, blocker)}`;
        if (!(await link(what, () => place.writer.addBlocker(key, blocker)))) unsaid.push(issueLabel(blocker));
      }
      if (unsaid.length > 0) {
        const body = `${draft.body}\n\n**Blocked by:** ${unsaid.join(", ")}`.trim();
        await link("its text doesn't say what blocks it", () =>
          place.write((to) => to.update(made[at].key, { body })).then(() => true),
        );
      }
    }
    if (loose.length > 0) {
      const list = loose.map(({ key, title }) => `- [ ] ${issueLabel(key)} ${title}`).join("\n");
      const body = `${asked.body ?? ""}\n\n## Issues\n\n${list}`.trim();
      await link("the epic's text doesn't list its issues", () =>
        place.write((to) => to.update(first.key, { body })).then(() => true),
      );
    }
    if (made.length > 0) place.changed();
    return result(null);
  }
}

/** GitLab's issues, signed in with the user's `glab` token. */
export async function cliGitLab(
  repo: RepoRef,
  host: string,
  options: { token?: string; fetch?: typeof fetch } = {},
): Promise<GitLabSource> {
  const token = options.token ?? (await tokenFromCli("gitlab", { hostname: host }));
  return new GitLabIssues({
    repo,
    token,
    baseUrl: `https://${host}/api/v4`,
    ...(options.fetch && { fetch: options.fetch }),
  });
}

/** The source named; without a name the only one there is besides the project's own issues. */
function pick(places: Place[], where: string): Place {
  const name = where.toLowerCase();
  const hosted = places.filter(({ source }) => source !== "local");
  const named = places.filter((each) => each.name.toLowerCase() === name);
  const found =
    name === ""
      ? hosted.length > 0
        ? hosted
        : places
      : named.length > 0
        ? named
        : places.filter((each) => each.names.some((other) => other.toLowerCase() === name));
  if (found.length === 1) return found[0];
  const all = places.map(told).join(", ");
  throw new Error(
    found.length === 0
      ? `there is no source of issues called ${where}; there are: ${all || "none"}`
      : `say where it goes: ${found.map(told).join(", ")}. Ask the user when you can't tell`,
  );
}

/** The issues that share words with the query, the closest first; without one, the newest open. */
export function rank(query: string, issues: TrackedIssue[]): TrackedIssue[] {
  const words = wordsOf(query);
  const newest = issues.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (words.size === 0) return newest.filter(({ state }) => state === "open");
  const score = (issue: TrackedIssue) => {
    const title = wordsOf(issue.title);
    const rest = wordsOf(`${issue.body} ${issue.labels.join(" ")}`);
    let sum = 0;
    for (const word of words) sum += title.has(word) ? 3 : rest.has(word) ? 1 : 0;
    return sum === 0 ? 0 : sum + (issue.state === "open" ? 0.5 : 0);
  };
  return newest
    .map((issue) => ({ issue, score: score(issue) }))
    .filter((each) => each.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ issue }) => issue);
}

const COMMON = new Set("the and for with that this from are was not has have when into its but you can".split(" "));

/** Its words without a plural's `s`, so that "exports" finds "export". */
function wordsOf(value: string): Set<string> {
  const words = value.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? [];
  return new Set(words.filter((word) => !COMMON.has(word)).map((word) => (word.length > 3 ? word.replace(/s$/, "") : word)));
}

/** A tracker's errors are written for the user; anything else might carry a host's text. */
function said(error: unknown): string {
  return error instanceof TrackerError || error instanceof ForgeAuthError
    ? error.message
    : "it couldn't be reached.";
}
