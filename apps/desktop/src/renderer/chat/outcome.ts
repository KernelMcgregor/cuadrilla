// What happened in a chat (`GET /api/projects/<name>/chats/<id>/outcome`, core/outcome.py in
// services/agentd): how its work ended, the repositories it changed, its checks and the next step,
// with what the chat's own record adds to it.

import { useEffect, useState } from "react";

import { asChecks, checkName, type Check, type Checks } from "./checks";
import { commandNames } from "./commands";
import { passedTests, type RecordEntry } from "./record";
import { isObject } from "./result";

export interface OutcomeRepo {
  /** Null for the folder's only one. */
  name: string | null;
  files: number;
  added: number;
  removed: number;
  commits: number;
  /** Files a pull request would lack. */
  uncommitted: number;
  pull_request: { number: number | null; state: string; draft?: boolean } | null;
  /** All of it went into its base without a pull request. */
  landed?: { base: string } | null;
}

export interface Outcome {
  /** The chat's when this was read: `next` holds for that one only. */
  state: string;
  /** Markdown: the lead's last words, or why its last turn failed. */
  said: string;
  /** How the lead's last turn did: done, failed, stopped… */
  ended: string;
  repos: OutcomeRepo[];
  checks: Checks | null;
  tests: { command: string; ok: boolean } | null;
  /** How many parts are new, changed and removed in the drawing of what changed; null: not drawn, or
   *  an older agentd. */
  diagram: Record<"added" | "modified" | "removed", number> | null;
  /** test, land or mark_done; null: none of these. */
  next: string | null;
}

export function asOutcome(raw: unknown): Outcome | null {
  if (!isObject(raw) || typeof raw.said !== "string" || !Array.isArray(raw.repos)) return null;
  const { tests } = raw;
  return {
    state: String(raw.state ?? ""),
    said: raw.said,
    ended: String(raw.ended ?? ""),
    repos: (raw.repos as OutcomeRepo[]).filter((repo) => isObject(repo)),
    checks: asChecks(raw),
    tests:
      isObject(tests) && typeof tests.command === "string" && typeof tests.ok === "boolean"
        ? { command: tests.command, ok: tests.ok }
        : null,
    diagram: isObject(raw.diagram)
      ? {
          added: Number(raw.diagram.added) || 0,
          modified: Number(raw.diagram.modified) || 0,
          removed: Number(raw.diagram.removed) || 0,
        }
      : null,
    next: typeof raw.next === "string" ? raw.next : null,
  };
}

/** The next step of a chat in `state`: the service's, or where it has none for a chat in review,
 *  what is left to you (commit, or ask the lead). Null for an outcome read in another state: once
 *  you mark the chat done, the last read says what was next before. */
export function nextOf(outcome: Outcome | null | undefined, state: string | undefined): string | null {
  if (!outcome || outcome.state !== state) return null;
  const { next, ended, repos } = outcome;
  if (next !== null || state !== "in_review") return next;
  if (ended === "failed" || ended === "stopped") return "ask";
  return repos.some((repo) => repo.uncommitted > 0) ? "commit" : null;
}

/** A read of the service, again when `key` changes; what is shown stays meanwhile. `undefined`
 *  until the first answer, null when there is none (an older agentd). No `path`: nothing is read. */
export function useRead<T>(
  path: string | null,
  key: string,
  as: (raw: unknown) => T | null,
): T | null | undefined {
  const [read, setRead] = useState<{ path: string; value: T | null } | null>(null);
  useEffect(() => {
    if (path === null) return;
    let current = true;
    window.openfleet.agentd.call("GET", path).then(
      (raw) => current && setRead({ path, value: as(raw) }),
      () => current && setRead((was) => (was?.path === path ? was : { path, value: null })),
    );
    return () => {
      current = false;
    };
  }, [path, key, as]);
  return read !== null && read.path === path ? read.value : undefined;
}

/** "2 new, 1 changed" parts, of the drawing of what changed. */
export function drawnSaid({ added, modified, removed }: NonNullable<Outcome["diagram"]>): string {
  const said = [
    added > 0 && `${added} new`,
    modified > 0 && `${modified} changed`,
    removed > 0 && `${removed} removed`,
  ].filter(Boolean);
  return said.length > 0 ? said.join(", ") : "no part changed";
}

export interface Said {
  text: string;
  tone?: "good" | "bad" | "waits";
}

/** "lint" of `pnpm lint`: the program that runs a script says nothing of it. */
const script = (command: string) =>
  commandNames(command)
    .map((name) => name.replace(/^(?:npm|pnpm|yarn|bun)(?: run)? (?=\S)/, ""))
    .join(", ");

const KINDS: Record<string, [passed: string, failed: string]> = {
  review: ["the reviewer approves", "the reviewer asks for changes"],
  preview: ["no errors in the Preview", "errors in the Preview"],
  owner: ["you said it is good", "you said it is not right yet"],
};

function checkSaid(check: Check): Said | null {
  const { name, state } = check;
  const [passed, failed] = KINDS[name] ?? [`${script(check.text)} passes`, `${script(check.text)} fails`];
  if (state === "passed") return { text: passed, tone: "good" };
  if (state === "failed") return { text: failed, tone: "bad" };
  // Your OK is the next step.
  if (name === "owner") return null;
  const what = KINDS[name] ? checkName(check) : state === "unchecked" ? check.text : script(check.text);
  if (state === "error") return { text: `${what} could not be finished`, tone: "bad" };
  return { text: state === "running" ? `${what} is running` : `${what} did not run`, tone: "waits" };
}

/** The checks that ran and did not, each in a few words. */
export function checksSaid(outcome: Outcome, record: readonly RecordEntry[]): Said[] {
  const { tests, checks, next } = outcome;
  const said: Said[] = [];
  if (tests !== null) {
    const run = record
      .flatMap((entry) => (entry.kind === "commands" ? (entry.commands ?? []) : [entry]))
      .findLast((entry) => entry.kind === "test" && entry.text === tests.command);
    const count = run ? passedTests(run) : null;
    said.push(
      tests.ok
        ? { text: `tests pass${count === null ? "" : ` (${count})`}`, tone: "good" }
        : { text: "tests fail", tone: "bad" },
    );
  }
  for (const check of checks?.checks ?? []) {
    // The agents' own run of the same tests says it already.
    if (tests !== null && check.name === "command" && script(check.text) === script(tests.command)) continue;
    const each = checkSaid(check);
    if (each !== null) said.push(each);
  }
  if (next === "test") said.push({ text: "not tested in the Preview yet", tone: "waits" });
  return said.length > 0 ? said : [{ text: "none ran" }];
}

/** What the agents' last answers leave open, and whose each is. */
export function stillOpen(record: readonly RecordEntry[]): { text: string; agentId: string }[] {
  const last = new Map<string, unknown>();
  for (const { kind, answer, agent_id } of record) {
    if (kind === "reply" && answer !== null) last.set(agent_id, answer.data);
  }
  return [...last].flatMap(([agentId, data]) => {
    const open = isObject(data) ? data.open : null;
    const items = Array.isArray(open) ? open : [open];
    return items
      .filter((text): text is string => typeof text === "string" && text.trim() !== "")
      .map((text) => ({ text, agentId }));
  });
}

/** From your last message to the last thing done: the round of work that just ended. */
export function round(record: readonly RecordEntry[], more: boolean): [string, string] | null {
  const from = record.findLast((entry) => entry.kind === "message") ?? (more ? undefined : record[0]);
  const to = record.at(-1);
  return from && to && to.id !== from.id ? [from.ts, to.ts] : null;
}
