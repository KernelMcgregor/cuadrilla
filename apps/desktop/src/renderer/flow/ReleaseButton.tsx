// Release, in the top bar and over the pull requests: there while a work branch is ahead of its
// release branch (Settings > Branch flow). It says first which pull requests it opens, one in each
// repository with something to release, and then where they are.

import { useState } from "react";

import { problem } from "../chats/api";
import { Button } from "../design/Button";
import { Dialog } from "../design/Dialog";
import { gitChanged } from "../source/changed";
import { release, toRelease, useBranchFlow, type Released, type RepoFlow } from "./flow";

const commits = (n: number) => `${n} ${n === 1 ? "commit" : "commits"}`;

export function ReleaseButton({ project, starts }: { project: string; starts: number }) {
  const { flow } = useBranchFlow(project, starts);
  /** What was to be released when it was opened: the button goes once nothing is. */
  const [asked, setAsked] = useState<RepoFlow[] | null>(null);
  const repos = flow?.release_button ? toRelease(flow) : [];
  return (
    <>
      {repos.length > 0 && (
        <Button className="release-button" aria-haspopup="dialog" onClick={() => setAsked(repos)}>
          Release
        </Button>
      )}
      {asked !== null && (
        <ReleaseDialog project={project} repos={asked} onClose={() => setAsked(null)} />
      )}
    </>
  );
}

function ReleaseDialog({
  project,
  repos,
  onClose,
}: {
  project: string;
  repos: RepoFlow[];
  onClose(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Released[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function open() {
    setBusy(true);
    setError(null);
    try {
      setDone(await release(project));
      gitChanged();
    } catch (failure) {
      setError(problem(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="Release" onClose={onClose}>
      <div className="release">
        <ul>
          {done === null
            ? repos.map((repo) => (
                <li key={repo.name ?? ""}>
                  <strong>{repo.name ?? project}</strong> <code>{repo.work.branch}</code> into{" "}
                  <code>{repo.release.branch}</code>, {commits(repo.ahead)}
                  {repo.unpushed > 0 && (
                    <small>
                      {commits(repo.unpushed)} on {repo.work.branch} not pushed: not in this release
                    </small>
                  )}
                </li>
              ))
            : done.map((each) => (
                <li key={each.name ?? ""}>
                  <strong>{each.name ?? project}</strong>{" "}
                  {each.url === null ? (
                    <span className="error" role="alert">
                      {each.error}
                    </span>
                  ) : (
                    <>
                      <a href={each.url} target="_blank" rel="noreferrer">
                        #{each.number ?? "pull request"}
                      </a>{" "}
                      {each.opened ? "opened" : "was open already"}
                    </>
                  )}
                </li>
              ))}
        </ul>
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="release-actions">
          <Button onClick={onClose}>{done === null ? "Cancel" : "Close"}</Button>
          {done === null && (
            <Button variant="primary" disabled={busy} onClick={() => void open()}>
              {repos.length === 1 ? "Open pull request" : `Open ${repos.length} pull requests`}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
