// @vitest-environment jsdom

// Workflows › Skills and tools (skills/SkillsPage.tsx), reached from the Workflows view.

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Inventory } from "../src/renderer/skills/inventory";
import { WorkflowsPanel } from "../src/renderer/workflows/WorkflowsPanel";
import { inventory, skill } from "./fixtures/inventory";
import { agent, live } from "./fixtures/live";

const RELEASE = skill(".claude/skills/release/SKILL.md", { description: "Cuts a **release**." });
const MINE = skill("~/.claude/skills/commit/SKILL.md");
const at = { source: { kind: "repo" as const, repo: "my-app" }, harnesses: ["claude"] };

let listing: Inventory;
let failing: string | null;
let call: ReturnType<typeof vi.fn>;

beforeEach(() => {
  failing = null;
  listing = inventory({
    skills: [RELEASE, MINE],
    warnings: [{ kind: "one_harness", name: "release", files: [RELEASE.file], missing: ["codex"] }],
    instructions: [{ ...at, file: "AGENTS.md", path: "/src/my-app/AGENTS.md" }],
    tools: [{ harness: "claude", name: "Bash", description: "Run shell commands" }],
    hooks: [
      {
        ...at,
        ...{ file: ".claude/settings.json", path: "/src/my-app/.claude/settings.json" },
        ...{ event: "PreToolUse", matcher: "Bash", type: "command", runs: "./check.sh", on: false },
      },
    ],
    roles: [{ name: "spec-writer", origin: "built-in", file: null, description: "Writes specs" }],
    problems: [{ file: ".claude/skills/broken/SKILL.md", reason: "no frontmatter" }],
  });
  call = vi.fn(async (_method: string, path: string) => {
    if (path.startsWith("/api/inventory/skill?")) return { text: "# Release\n\nRun `pnpm release`." };
    if (path.startsWith("/api/inventory?")) {
      if (failing !== null) throw new Error(failing);
      return listing;
    }
    if (path.startsWith("/api/roles")) return { roles: [], problems: [], targets: ["user"] };
    return { workflows: [], targets: ["repo", "user"] };
  });
  window.openfleet = {
    service: { status: async () => ({ state: "running" }), onStatus: () => () => {} },
    agentd: {
      watchEvents: () => () => {},
      watchChat: () => () => {},
      call,
      current: async () => live([agent("lead-1a2b")]),
      onState: () => () => {},
    },
  } as unknown as typeof window.openfleet;
});

afterEach(cleanup);

async function open() {
  const user = userEvent.setup();
  render(<WorkflowsPanel go={{ page: "skills" }} />);
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith("GET", "/api/inventory?project=my-app"),
  );
  await waitFor(() => expect(document.querySelector("[aria-busy=true]")).toBeNull());
  return user;
}

const page = () => screen.getByRole("region", { name: "Skills and tools" });
const kind = (name: RegExp) => within(screen.getByRole("list", { name: "Kinds" })).getByRole("button", { name });

it("lists the skills by source, with who reads them, warnings and unreadable files", async () => {
  await open();
  const repo = screen.getByRole("region", { name: "Skills: This repo" });
  const row = within(repo).getByRole("button");
  expect(within(row).getByText("release", { selector: ".skill-about strong" })).toBeTruthy();
  expect(within(row).getByText(".claude/skills/release")).toBeTruthy();
  expect(within(row).getByText("Claude Code")).toBeTruthy();
  expect(within(row).getByText("Only in .claude/skills: Codex won't see it")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Skills: You" })).toBeTruthy();
  expect(screen.getByText(/no frontmatter/)).toBeTruthy();
  expect(kind(/^Skills/).textContent).toBe("Skills2");
});

it("opens a skill as a page, and goes back", async () => {
  const user = await open();
  await user.click(screen.getByRole("button", { name: /^release/ }));
  expect(await screen.findByRole("heading", { name: "Release" })).toBeTruthy();
  expect(screen.getByText("pnpm release").tagName).toBe("CODE");
  expect(call).toHaveBeenCalledWith(
    "GET",
    "/api/inventory/skill?project=my-app&path=%2Fsrc%2Fmy-app%2F.claude%2Fskills%2Frelease%2FSKILL.md",
  );
  await user.click(screen.getByRole("button", { name: "Copy path" }));
  expect(await navigator.clipboard.readText()).toBe(RELEASE.path);
  await user.click(screen.getByRole("button", { name: "All skills" }));
  expect(screen.getByRole("region", { name: "Skills: You" })).toBeTruthy();
});

it("searches the kind that shows", async () => {
  const user = await open();
  await user.click(screen.getByRole("button", { name: "Search skills" }));
  await user.type(screen.getByRole("searchbox", { name: "Search skills" }), "COMMIT");
  expect(within(page()).queryByRole("button", { name: /^release/ })).toBeNull();
  expect(within(page()).getByRole("button", { name: /^commit/ })).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(within(page()).getByRole("button", { name: /^release/ })).toBeTruthy();
});

it("shows the other kinds in plain words", async () => {
  const user = await open();
  await user.click(kind(/^Tools/));
  expect(within(screen.getByRole("region", { name: "Tools: Claude Code" })).getByText("Run shell commands")).toBeTruthy();
  await user.click(kind(/^Hooks/));
  expect(screen.getByText("Before a tool runs: Bash")).toBeTruthy();
  expect(screen.getByText("Off")).toBeTruthy();
  await user.click(kind(/^MCP servers/));
  expect(screen.getByText("Servers that give your agents more tools show here.")).toBeTruthy();
  await user.click(kind(/^Instructions/));
  expect(screen.getByText("AGENTS.md")).toBeTruthy();
});

it("opens a role on the Roles page", async () => {
  const user = await open();
  await user.click(kind(/^Roles/));
  await user.click(screen.getByRole("button", { name: /^spec writer/ }));
  expect(await screen.findByRole("region", { name: "Roles" })).toBeTruthy();
});

it("says why it could not be read, and tries again", async () => {
  failing = "agentd is not reachable";
  const user = await open();
  expect((await screen.findByRole("alert")).textContent).toContain("agentd is not reachable");
  failing = null;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("region", { name: "Skills: This repo" })).toBeTruthy();
});

it("reads again when you come back to the window", async () => {
  await open();
  listing = { ...listing, skills: [RELEASE] };
  window.dispatchEvent(new Event("focus"));
  await waitFor(() => expect(kind(/^Skills/).textContent).toBe("Skills1"));
});
