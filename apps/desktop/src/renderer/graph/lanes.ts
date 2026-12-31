// Where each commit of the graph is drawn: the order of the rows, and the lanes that run through
// each, as docs/design/45-history-commit-detail.png draws them. The lanes follow VS Code's Source
// Control Graph (microsoft/vscode, src/vs/workbench/contrib/scm/browser/scmHistory.ts, MIT; see
// NOTICE): each row takes the lanes the row above left, ends those that wait for its commit, and
// leaves one for each of its parents.

import type { GitGraph, GraphCommit } from "../../main/git";

/** The colours besides the base's, --lane-1 to --lane-6, taken in turn. */
export const LANE_COLOURS = 6;

/** A line in a row, between columns: from its top or its commit, to its bottom or its commit. */
export interface Line {
  kind: "through" | "in" | "out";
  from: number;
  to: number;
  colour: number;
}

export interface Row {
  commit: GraphCommit;
  /** The column of its node. */
  column: number;
  /** 0 is the base's. */
  colour: number;
  lines: Line[];
}

/** The commits these reach, among those read. */
export function reach(byHash: ReadonlyMap<string, GraphCommit>, heads: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const next = [...heads];
  for (let hash = next.pop(); hash !== undefined; hash = next.pop()) {
    const commit = byHash.get(hash);
    if (commit === undefined || seen.has(hash)) continue;
    seen.add(hash);
    next.push(...commit.parents);
  }
  return seen;
}

/** A branch's head, and its remote branch's, as the commits read name them. */
function headsOf(graph: GitGraph, name: string): string[] {
  const branch = graph.branches.find((each) => each.name === name);
  if (branch === undefined) return [];
  const ofRemote = graph.commits.find((commit) =>
    commit.refs.some((ref) => ref.kind === "remote" && ref.name === branch.upstream),
  );
  return ofRemote === undefined ? [branch.head] : [branch.head, ofRemote.hash];
}

/** What of the graph to draw: the history of some branches, or some commits wherever they are.
 *  Null: all of it. */
export type Shown = { branches: readonly string[] } | { hashes: ReadonlySet<string> } | null;

function pick(graph: GitGraph, shown: Shown): GraphCommit[] {
  if (shown === null) return graph.commits;
  if ("branches" in shown) {
    const byHash = new Map(graph.commits.map((commit) => [commit.hash, commit]));
    const wanted = reach(byHash, shown.branches.flatMap((name) => headsOf(graph, name)));
    return graph.commits.filter(({ hash }) => wanted.has(hash));
  }
  // A line only goes from a commit to its own parent, never over those left out.
  return graph.commits
    .filter(({ hash }) => shown.hashes.has(hash))
    .map((commit) => ({ ...commit, parents: commit.parents.filter((each) => shown.hashes.has(each)) }));
}

/** The newest first, but a commit always after its children. */
export function orderCommits(graph: GitGraph, shown: Shown = null): GraphCommit[] {
  const commits = pick(graph, shown);
  const byHash = new Map(commits.map((commit) => [commit.hash, commit]));

  const children = new Map<string, number>();
  for (const { parents } of commits)
    for (const parent of parents) children.set(parent, (children.get(parent) ?? 0) + 1);
  const time = new Map(commits.map(({ hash, committerDate }) => [hash, Date.parse(committerDate)]));
  const before = (a: GraphCommit, b: GraphCommit) => time.get(b.hash)! - time.get(a.hash)!;

  const ready = commits.filter(({ hash }) => !children.has(hash));
  const ordered: GraphCommit[] = [];
  while (ready.length > 0) {
    let first = 0;
    for (let i = 1; i < ready.length; i++) if (before(ready[i], ready[first]) < 0) first = i;
    const [commit] = ready.splice(first, 1);
    ordered.push(commit);
    for (const parent of commit.parents) {
      const left = children.get(parent)! - 1;
      children.set(parent, left);
      const freed = left === 0 ? byHash.get(parent) : undefined;
      if (freed !== undefined) ready.push(freed);
    }
  }
  return ordered;
}

/** Each branch's colour, in the order the whole graph draws them, whatever part of it shows: a
 *  remote branch has its local one's. */
export function laneColours(graph: GitGraph): (branch: string) => number {
  const localOf = new Map(
    graph.branches.flatMap(({ name, upstream }) => (upstream === null ? [] : [[upstream, name]])),
  );
  const given = new Map([[graph.base, 0]]);
  const colourOf = (branch: string) => {
    const name = localOf.get(branch) ?? branch;
    const known = given.get(name);
    if (known !== undefined) return known;
    const next = ((given.size - 1) % LANE_COLOURS) + 1;
    given.set(name, next);
    return next;
  };
  for (const { branch } of orderCommits(graph)) colourOf(branch);
  return colourOf;
}

/** The commits that are their branch's own: those its head reaches by first parents. The rest came
 *  in with a merge, from a branch that is gone, and are drawn in a colour apart. */
function ownCommits(graph: GitGraph): Set<string> {
  const byHash = new Map(graph.commits.map((commit) => [commit.hash, commit]));
  const own = new Set<string>();
  for (const { name, upstream } of graph.branches) {
    for (const head of headsOf(graph, name)) {
      let commit = byHash.get(head);
      while (commit !== undefined && !own.has(commit.hash)) {
        if (commit.branch === name || commit.branch === upstream) own.add(commit.hash);
        commit = byHash.get(commit.parents[0]);
      }
    }
  }
  return own;
}

/** A colour none of these lanes has, if there is one. */
function free(lanes: readonly Lane[]): number {
  const taken = new Set(lanes.map((lane) => lane.colour));
  for (let colour = 1; colour <= LANE_COLOURS; colour++) if (!taken.has(colour)) return colour;
  return (lanes.length % LANE_COLOURS) + 1;
}

/** A lane waits for a commit. The base's is kept free on the left until its first commit. */
interface Lane {
  hash: string;
  colour: number;
  drawn: boolean;
}

export function layOut(graph: GitGraph, shown: Shown = null): Row[] {
  const commits = orderCommits(graph, shown);
  const colourOf = laneColours(graph);
  const byHash = new Map(commits.map((commit) => [commit.hash, commit]));
  const own = ownCommits(graph);
  const tip = commits.find((commit) => colourOf(commit.branch) === 0);
  let lanes: Lane[] = tip === undefined ? [] : [{ hash: tip.hash, colour: 0, drawn: false }];

  return commits.map((commit) => {
    const waiting = lanes.findIndex((lane) => lane.hash === commit.hash);
    const colour =
      waiting === -1 || own.has(commit.hash) ? colourOf(commit.branch) : lanes[waiting].colour;
    const column = waiting === -1 ? lanes.length : waiting;
    const [first, ...merged] = commit.parents;
    const down: Lane[] = first === undefined ? [] : [{ hash: first, colour, drawn: true }];
    const lines: Line[] = [];
    const next: Lane[] = [];

    lanes.forEach((lane, from) => {
      if (lane.hash === commit.hash) {
        if (lane.drawn) lines.push({ kind: "in", from, to: column, colour: lane.colour });
        if (from === column) next.push(...down);
        return;
      }
      if (lane.drawn) lines.push({ kind: "through", from, to: next.length, colour: lane.colour });
      next.push({ ...lane });
    });
    if (waiting === -1) next.push(...down);
    // Nothing before its column ends here, so its own lane goes straight down.
    if (down.length > 0) lines.push({ kind: "out", from: column, to: column, colour });

    for (const hash of merged) {
      let to = next.findIndex((lane) => lane.hash === hash);
      if (to === -1) {
        to = next.length;
        const parent = byHash.get(hash);
        const known = parent !== undefined && own.has(hash);
        const colour = known ? colourOf(parent.branch) : free([...lanes, ...next]);
        next.push({ hash, colour, drawn: true });
      }
      next[to].drawn = true;
      lines.push({ kind: "out", from: column, to, colour: next[to].colour });
    }
    lanes = next;
    return { commit, column, colour, lines };
  });
}

/** How many columns the rows take. */
export function columnsOf(rows: readonly Row[]): number {
  let last = 0;
  for (const { column, lines } of rows)
    last = Math.max(last, column, ...lines.flatMap(({ from, to }) => [from, to]));
  return last + 1;
}
