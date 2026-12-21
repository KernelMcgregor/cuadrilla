// A fake Linear team for the Issues panel's reader and Assign to agent: ENG-12 and ENG-14, the
// second blocked by the first, signed in as dev-one.

import type { LinearIssue } from "@openfleet/forge";
import { vi } from "vitest";

import type { LinearSource } from "../../src/main/issueSource";

export function linearIssue(identifier: string, fields: Partial<LinearIssue> = {}): LinearIssue {
  const user = { login: "dev-two", isBot: false };
  return {
    identifier,
    title: `Issue ${identifier}`,
    body: "Untrusted text.",
    state: "open",
    author: user,
    labels: [],
    assignees: [],
    milestone: null,
    createdAt: "2026-01-01T12:00:00Z",
    updatedAt: "2026-01-01T12:00:00Z",
    url: `https://linear.app/my-team/issue/${identifier}`,
    ...fields,
  };
}

export function fakeLinear(overrides: Partial<LinearSource> = {}): LinearSource {
  return {
    listIssues: vi.fn(async () => [
      linearIssue("ENG-12", {
        labels: [{ name: "bug", color: "#d9534f" }],
        assignees: [{ login: "dev-one", isBot: false }],
        milestone: "v1.0",
      }),
      linearIssue("ENG-14"),
    ]),
    getIssue: vi.fn(async (identifier: string) => linearIssue(identifier)),
    listBlockers: vi.fn(async (identifier: string) => (identifier === "ENG-14" ? ["ENG-12"] : [])),
    currentUser: vi.fn(async () => ({ login: "dev-one", isBot: false })),
    ...overrides,
  };
}
