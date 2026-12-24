// The key an issue goes by, as people write it, and a Linear team's key. No imports: the renderer
// uses it too.

/** An issue's key: a repo host's number as text (`"12"`), or a Linear identifier (`"ENG-123"`). */
export type IssueKey = string;

const NUMBER_KEY = /^[1-9]\d{0,8}$/;
const TEAM_KEY = /^[A-Z][A-Z0-9]{0,9}$/;

/** A Linear team's key, such as `ENG`: the part before the dash in its issues' identifiers. */
export function isTeamKey(value: unknown): value is string {
  return typeof value === "string" && TEAM_KEY.test(value);
}

/** The issue as people write it: `#12` on a repo host, `ENG-123` in Linear; `frontend #12` when
 *  its folder holds several repositories. */
export const issueLabel = (key: IssueKey, repo?: string) => {
  const label = NUMBER_KEY.test(key) ? `#${key}` : key;
  return repo === undefined ? label : `${repo} ${label}`;
};

/** One of a folder's sources: its GitHub repositories are one each (`github:frontend`). */
export const sourceId = ({ source, repo }: { source: string; repo?: string }): string =>
  repo === undefined ? source : `${source}:${repo}`;
