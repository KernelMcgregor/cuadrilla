// A structured answer (RecordEntry.answer), sorted into what its card shows (ResultCard.tsx): the
// parts that the role schemas of services/agentd (`roles/*.schema.json`) have in common, and
// everything else as labelled fields, whatever its shape.

import type { Tone } from "../design/Badge";
import { spoken } from "./words";

export interface Commit {
  hash: string;
  subject: string;
}

export interface Field {
  key: string;
  label: string;
  value: unknown;
}

export interface Result {
  status: { text: string; tone?: Tone } | null;
  /** Markdown. */
  summary: string | null;
  commits: Commit[];
  /** One line: the command and how it ended. */
  tests: string | null;
  fields: Field[];
}

/** One of a list, such as a finding or a planned task. */
export interface Item {
  title: string | null;
  severity: { text: string; tone?: Tone } | null;
  /** `src/api.ts:12`. */
  place: string | null;
  fields: Field[];
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

const STATUS = new Map<string, { text: string; tone: Tone }>([
  ["done", { text: "Done", tone: "passed" }],
  ["partial", { text: "Partly done", tone: "waiting" }],
  ["blocked", { text: "Blocked", tone: "failed" }],
  ["approve", { text: "Approved", tone: "passed" }],
  ["changes_requested", { text: "Changes requested", tone: "waiting" }],
  ["pass", { text: "Passed", tone: "passed" }],
  ["fail", { text: "Failed", tone: "failed" }],
]);

const SEVERITY = new Map<string, Tone>([
  ["high", "failed"],
  ["medium", "waiting"],
]);

/** Where the key's own words would not say it. */
const LABELS = new Map<string, string>([
  ["open", "Open"],
  ["memory", "To remember"],
  ["acceptance", "Done when"],
]);

/** What names one of a list, the first there is. */
const TITLES = ["title", "problem", "test", "name"];

/** Whether there is nothing in it to show. */
const isEmpty = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  (typeof value === "string" && value.trim() === "") ||
  (Array.isArray(value) && value.every(isEmpty)) ||
  (isObject(value) && Object.values(value).every(isEmpty));

/** An object's fields that say something, but those shown otherwise. */
const fieldsOf = (data: Record<string, unknown>, shown: readonly string[] = []): Field[] =>
  Object.entries(data)
    .filter(([key, value]) => !shown.includes(key) && !isEmpty(value))
    .map(([key, value]) => ({ key, label: LABELS.get(key) ?? spoken(key), value }));

const isCommits = (value: unknown): value is Commit[] =>
  Array.isArray(value) &&
  value.every((each) => isObject(each) && isText(each.hash) && typeof each.subject === "string");

export function resultOf(data: unknown): Result {
  const result: Result = { status: null, summary: null, commits: [], tests: null, fields: [] };
  if (!isObject(data)) {
    return { ...result, fields: isEmpty(data) ? [] : [{ key: "result", label: "Result", value: data }] };
  }
  // The chat's header has the branch.
  const shown = ["branch"];
  const state = ["status", "verdict"].find((key) => isText(data[key]));
  if (state !== undefined) {
    const word = data[state] as string;
    shown.push(state);
    result.status = STATUS.get(word.toLowerCase()) ?? { text: spoken(word) };
  }
  for (const key of ["summary", "tests"] as const) {
    const text = data[key];
    if (!isText(text)) continue;
    shown.push(key);
    result[key] = text;
  }
  if (isCommits(data.commits)) {
    shown.push("commits");
    result.commits = data.commits;
  }
  return { ...result, fields: fieldsOf(data, shown) };
}

export function itemOf(data: Record<string, unknown>): Item {
  const shown: string[] = [];
  const title = TITLES.find((key) => isText(data[key]));
  if (title !== undefined) shown.push(title);
  const { severity, file, line } = data;
  if (isText(severity)) shown.push("severity");
  if (isText(file)) {
    shown.push("file");
    if (typeof line === "number") shown.push("line");
  }
  return {
    title: title === undefined ? null : (data[title] as string),
    severity: isText(severity)
      ? { text: spoken(severity), tone: SEVERITY.get(severity.toLowerCase()) }
      : null,
    place: isText(file) ? (typeof line === "number" ? `${file}:${line}` : file) : null,
    fields: fieldsOf(data, shown),
  };
}
