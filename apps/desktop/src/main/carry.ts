// Your uncommitted changes, taken along to another branch (#781, ADR 0036): what is staged stays
// staged. Git moves them by itself unless a file differs between the two branches; then they go
// through a stash. Whether they fit is worked out first, without touching a file, and what turns
// out not to fit after all is put back as it was.

import { randomUUID } from "node:crypto";

import type { GitRunner } from "./git";
import { parseStatus, readStashes, statusOf, topOf } from "./source";

/** How many of the files in the way are named. */
const NAMED = 3;

const listed = (text: string) => text.split("\0").filter((path) => path !== "");

const named = (paths: readonly string[]) => {
  const more = paths.length - NAMED;
  return `${paths.slice(0, NAMED).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
};

export interface Move {
  /** The branch it goes to, as it is named to you. */
  name: string;
  /** What it starts from: a branch or a commit. */
  to: string;
  /** Git's command that goes there. */
  switch: string[];
  /** The local branch that command makes, removed again if the changes don't fit. */
  makes: string | null;
}

/** Goes to another branch with the uncommitted changes: null, or why they can't go there, with
 *  nothing changed. `run` reads; `act` changes something, and gives git's reason. */
export async function carry(
  run: GitRunner,
  act: GitRunner,
  folder: string,
  move: Move,
): Promise<string | null> {
  try {
    await act(move.switch, folder);
    return null;
  } catch (error) {
    // In git's words, in English (runGitRemote). Any other failure is the answer: an unfinished
    // merge, above all, which a stash would lose.
    if (!String(error).includes("would be overwritten")) throw error;
  }
  const top = await topOf(run, folder);
  const why = await misfit(run, act, top, move.to);
  if (why !== null) return `Your changes can't go to ${move.name}: ${why}. Nothing was changed.`;
  return throughStash(run, act, top, move);
}

/** What of the uncommitted changes doesn't fit on `to`, or null. Only objects are written. */
async function misfit(run: GitRunner, act: GitRunner, top: string, to: string): Promise<string | null> {
  const { changes } = parseStatus(await statusOf(run, top));
  const literal = (args: string[]) => run(["--literal-pathspecs", ...args], top);
  const fresh = changes.filter((change) => change.unstaged === "untracked").map(({ path }) => path);
  if (fresh.length > 0) {
    const there = listed(await literal(["ls-tree", "-r", "-z", "--name-only", "--full-tree", to, "--", ...fresh]));
    if (there.length > 0) return `it has its own ${named(there)}`;
  }
  const stash = (await act(["stash", "create"], top)).trim();
  if (stash === "") return null;
  // Merged from the commit checked out, not from where the branches parted: what a stash applies.
  const tree = async (commit: string, ...parents: string[]) =>
    (await run(["commit-tree", `${commit}^{tree}`, "-m", "carry", ...parents.flatMap((each) => ["-p", each])], top)).trim();
  const base = await tree("HEAD");
  const [theirs, yours] = [await tree(to, base), await tree(stash, base)];
  const merges = (one: string, other: string) =>
    run(["merge-tree", "--write-tree", one, other], top).then(
      () => true,
      () => false,
    );
  // A git before 2.38 can't tell: the stash itself then says.
  if ((await merges(theirs, yours)) || !(await merges(base, base))) return null;
  const mine = listed(await run(["diff", "-z", "--name-only", "--no-renames", "HEAD", stash], top));
  const both = listed(await literal(["diff", "-z", "--name-only", "--no-renames", "HEAD", to, "--", ...mine]));
  return `it has other changes to ${both.length > 0 ? named(both) : "the same files"}`;
}

/** By way of a stash, which goes away once they are there. */
async function throughStash(run: GitRunner, act: GitRunner, top: string, move: Move): Promise<string | null> {
  const branch = (await run(["branch", "--show-current"], top)).trim();
  const head = (await run(["rev-parse", "HEAD"], top)).trim();
  // Worktrees share the list, so ours is found by a name of its own.
  const label = `cuadrilla: to ${move.name} (${randomUUID().slice(0, 8)})`;
  await act(["stash", "push", "--include-untracked", "-m", label], top);
  const stash = (await readStashes(run, top)).find(({ message }) => message === label)?.hash;
  if (stash === undefined) return `Your changes are in the stash "${label}": Git no longer lists it.`;
  let moved = false;
  try {
    await act(move.switch, top);
    moved = true;
    await act(["stash", "apply", "--index", stash], top);
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    try {
      if (moved) await goBack(run, act, top, move, stash, branch, head);
      await act(["stash", "apply", "--index", stash], top);
    } catch (second) {
      const then = second instanceof Error ? second.message : String(second);
      const now = (await run(["branch", "--show-current"], top).catch(() => "")).trim();
      return (
        `${said}\nPutting them back failed too: ${then}\n` +
        `You are on ${now || "no branch"}, and your changes are in the stash "${label}".`
      );
    }
    await dropStash(run, act, top, stash).catch(() => {});
    return `${said}\nYour changes are as they were, on ${branch || head.slice(0, 7)}.`;
  }
  // One more copy of what is there does no harm.
  await dropStash(run, act, top, stash).catch(() => {});
  return null;
}

/** Undoes a stash half applied on the other branch, and the switch. All it removes is in the stash. */
async function goBack(
  run: GitRunner,
  act: GitRunner,
  top: string,
  move: Move,
  stash: string,
  branch: string,
  head: string,
): Promise<void> {
  await act(["reset", "--hard", "-q"], top);
  const fresh = await run(["ls-tree", "-r", "-z", "--name-only", `${stash}^3`], top).then(listed, () => []);
  if (fresh.length > 0) await act(["--literal-pathspecs", "clean", "-f", "-q", "--", ...fresh], top);
  await act(branch === "" ? ["switch", "--detach", head] : ["switch", "--no-guess", branch], top);
  if (move.makes !== null) await act(["branch", "-D", move.makes], top);
}

/** Drops one stash by its hash. False: another took its place meanwhile, and was put back; null:
 *  it is gone. */
export async function dropStash(run: GitRunner, act: GitRunner, folder: string, hash: string): Promise<boolean | null> {
  const place = (await readStashes(run, folder)).findIndex((each) => each.hash === hash);
  if (place === -1) return null;
  const said = await act(["stash", "drop", `stash@{${place}}`], folder);
  const dropped = /\(([0-9a-f]{40,})\)/.exec(said)?.[1];
  if (dropped === undefined || dropped === hash) return true;
  // Another was stashed since the look above, from a worktree: the one dropped goes back.
  const subject = (await run(["log", "-1", "--format=%s", dropped], folder)).trim();
  await act(["stash", "store", "-m", subject, dropped], folder);
  return false;
}
