// Review requests, at the top of the Pull request panel: a project's open pull requests that wait
// for the user's review (src/main/reviews.ts). Review with agents starts the read-only review
// team on one and opens its session; a request that already has one opens it instead. Nothing
// here posts to the host. Read when the project changes and on Refresh.

import { useCallback, useEffect, useRef, useState } from "react";

import type { ReviewRequestsResult } from "../../main/reviews";
import { reviewName } from "../../main/task";
import { ForgeProblem } from "../forge/SignIn";
import { selectAgent } from "../session/selection";
import { childRepos, type ProjectView } from "../tasks/state";

type Request = Extract<ReviewRequestsResult, { ok: true }>["requests"][number];
/** The requests, each with its repository when the folder holds them (ADR 0019). `failed`: the
 *  repositories whose requests couldn't be read, and why. */
type Requests =
  | {
      ok: true;
      host: string;
      requests: (Request & { repo?: string })[];
      failed?: { repo: string; error: string }[];
    }
  | Extract<ReviewRequestsResult, { ok: false }>;

/** Those of every repository the folder holds. One that can't be read hides none of the others. */
async function requestsOf(project: ProjectView): Promise<Requests> {
  const { git } = window.openfleet;
  const repos = childRepos(project);
  if (repos.length === 0) return git.reviewRequests(project.name);
  const results = await Promise.all(
    repos.map(async ({ name }) => ({
      name,
      result: await git
        .reviewRequests(project.name, name)
        .catch((failure: unknown) => ({ ok: false as const, error: message(failure) })),
    })),
  );
  const read = results.flatMap(({ name, result }) => (result.ok ? [{ name, result }] : []));
  return {
    ok: true,
    host: [...new Set(read.map(({ result }) => result.host))].join(" and "),
    requests: read.flatMap(({ name, result }) =>
      result.requests.map((request) => ({ ...request, repo: name })),
    ),
    failed: results.flatMap(({ name, result }) =>
      result.ok ? [] : [{ repo: name, error: result.error }],
    ),
  };
}

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export function ReviewRequests({
  projects,
  archived,
  current,
  open,
}: {
  projects: ProjectView[];
  archived: string[];
  /** The selected agent's project, the one shown first. */
  current: string | null;
  /** Unfolded at first: no agent's pull request to show below. */
  open: boolean;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [result, setResult] = useState<Requests | null>(null);
  const [reading, setReading] = useState(false);
  const [starting, setStarting] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const latest = useRef(0);

  const project =
    projects.find((p) => p.name === chosen) ??
    projects.find((p) => p.name === current) ??
    projects[0] ??
    null;
  const name = project?.name ?? null;
  const shown = useRef(project);
  shown.current = project;
  const repos = project?.repos?.map((repo) => repo.name).join("\n");

  const read = useCallback(async () => {
    if (name === null || shown.current === null) return;
    const ticket = ++latest.current;
    setReading(true);
    try {
      const next = await requestsOf(shown.current);
      if (ticket === latest.current) setResult(next);
    } catch (failure) {
      if (ticket === latest.current) setResult({ ok: false, error: message(failure) });
    } finally {
      if (ticket === latest.current) setReading(false);
    }
  }, [name, repos]);

  useEffect(() => {
    setResult(null);
    setNotice(null);
    void read();
  }, [read]);

  if (project === null) return null;

  /** The request's review lead, when one was started and not archived. */
  const reviewOf = (number: number) =>
    project.agents.find(
      (agent) => agent.name === reviewName(number) && !archived.includes(agent.id),
    ) ?? null;

  const start = async (number: number) => {
    setStarting(number);
    setNotice(null);
    try {
      const started = await window.openfleet.git.startReview(project.name, number);
      if (started.ok) {
        setNotice({ error: false, text: `Started ${started.agentId} on #${number}.` });
        selectAgent(started.agentId);
      } else {
        setNotice({ error: true, text: started.error });
      }
    } catch (failure) {
      setNotice({ error: true, text: message(failure) });
    } finally {
      setStarting(null);
    }
  };

  const requests = result?.ok ? result.requests : [];
  return (
    <details className="pr-requests" open={open} aria-busy={reading}>
      <summary>
        Review requests{result?.ok && result.host !== "" ? ` (${requests.length})` : ""}
      </summary>
      <div className="pr-bar">
        {projects.length > 1 && (
          <select
            aria-label="Project"
            value={project.name}
            onChange={(event) => setChosen(event.target.value)}
          >
            {projects.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          aria-label="Refresh review requests"
          onClick={() => void read()}
          disabled={reading}
        >
          Refresh
        </button>
      </div>
      {notice !== null && (
        <p className={notice.error ? "error" : "sent"} role="status">
          {notice.text}
        </p>
      )}
      {result?.ok &&
        result.failed?.map(({ repo, error }) => (
          <ForgeProblem
            key={repo}
            className="notice"
            message={`${repo}: ${error}`}
            onSignedIn={() => void read()}
          />
        ))}
      {result === null ? (
        <p className="placeholder">Reading the review requests…</p>
      ) : !result.ok ? (
        <ForgeProblem className="error" message={result.error} onSignedIn={() => void read()} />
      ) : requests.length === 0 ? (
        // No host: none of the folder's repositories could be read, as said above.
        result.host !== "" && <p className="placeholder">No pull requests on {result.host} wait for your review.</p>
      ) : (
        <ul className="pr-request-list">
          {requests.map((request) => {
            const review = reviewOf(request.number);
            return (
              <li key={`${request.repo ?? ""}#${request.number}`}>
                <span className="number">
                  {request.repo !== undefined && `${request.repo} `}#{request.number}
                </span> {request.title}{" "}
                <span className="pr-meta">
                  by {request.author}
                  {request.draft ? " · draft" : ""}
                </span>{" "}
                {/* A review is a chat on the repository's branch: in one of several, #585. */}
                {request.repo !== undefined ? null : review !== null ? (
                  <button type="button" onClick={() => selectAgent(review.id)}>
                    Open review
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={starting !== null}
                    onClick={() => void start(request.number)}
                  >
                    {starting === request.number ? "Starting…" : "Review with agents"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </details>
  );
}
