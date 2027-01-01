// @vitest-environment jsdom

// Workflows › Skills and tools (skills/SkillsPage.tsx), reached from the Workflows view.

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";

import type { Inventory } from "../src/renderer/skills/inventory";
// The page loads the writing editor when it first shows. Loaded here, before any test runs, or the
// first wait for it races that load on a busy machine.
import "../src/renderer/skills/Writing";
import { WorkflowsPanel } from "../src/renderer/workflows/WorkflowsPanel";
import { inventory, skill } from "./fixtures/inventory";
import { agent, live } from "./fixtures/live";

const RELEASE = skill(".claude/skills/release/SKILL.md", { description: "Cuts a **release**." });
const MINE = skill("~/.claude/skills/commit/SKILL.md");
const TEXT = "# Release\n\nRun `pnpm release` in <500 ms.\n";
const RULES = "---\nglobs: src/**\n---\n\nUse `pnpm`.\n";
const at = { source: { kind: "repo" as const, repo: "my-app" }, harnesses: ["claude"] };

let listing: Inventory;
let failing: string | null;
let locked: boolean;
let post: Mock<(action?: string, body?: unknown) => Promise<{ path: string }>>;
let call: Mock<(method: string, path: string, body?: unknown) => Promise<unknown>>;

beforeEach(() => {
  failing = null;
  locked = false;
  post = vi.fn(async () => ({ path: RELEASE.path }));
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
    roles: [{ name: "spec-writer", origin: "built-in", file: null, description: "Writes specs", tools: ["Read"], skills: ["release"], used_by: ["ship"] }],
    problems: [{ file: ".claude/skills/broken/SKILL.md", reason: "no frontmatter" }],
  });
  call = vi.fn(async (_method: string, path: string, body?: unknown) => {
    if (path.startsWith("/api/inventory/skill/")) return post(path.split("/").at(-1), body);
    if (path.startsWith("/api/inventory/skill?"))
      return { name: "release", description: "Cuts a release.", text: TEXT, version: "v1", locked };
    if (path.startsWith("/api/inventory/instruction?")) return { text: RULES };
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

const details = (name: string) => screen.getByRole("article", { name });

it("lists the skills by source in short rows, with what to watch for", async () => {
  await open();
  const repo = screen.getByRole("region", { name: "Skills: This repo" });
  const row = within(repo).getByRole("button", { name: /^release/ });
  expect(within(row).getByText("release", { selector: ".skill-name strong" })).toBeTruthy();
  // The whole path and the warning's words are its tooltips, not text of the row.
  expect(row.title).toBe(".claude/skills/release/SKILL.md");
  expect(within(row).getByRole("img", { name: "Only in .claude/skills: Codex won't see it" })).toBeTruthy();
  expect(row.textContent).toBe("releaseCuts a release.");
  expect(screen.getByRole("region", { name: "Skills: You" })).toBeTruthy();
  expect(screen.getByText(/no frontmatter/)).toBeTruthy();
  expect(kind(/^Skills/).textContent).toBe("Skills 2");
  expect(screen.getByText("Pick a skill to read it here.")).toBeTruthy();
});

it("opens a skill beside the list, which stays with its row marked", async () => {
  const user = await open();
  const row = screen.getByRole("button", { name: /^release/ });
  await user.click(row);
  const shown = details("release");
  expect(await within(shown).findByText("pnpm release")).toBeTruthy();
  // Its title is the header's already.
  expect(within(shown).getAllByRole("heading")).toHaveLength(1);
  expect(within(shown).getByText("This repo")).toBeTruthy();
  expect(within(shown).getByText("Claude Code")).toBeTruthy();
  expect(within(shown).getByText("Only in .claude/skills: Codex won't see it")).toBeTruthy();
  expect(call).toHaveBeenCalledWith(
    "GET",
    "/api/inventory/skill?project=my-app&path=%2Fsrc%2Fmy-app%2F.claude%2Fskills%2Frelease%2FSKILL.md",
  );
  await user.click(within(shown).getByRole("button", { name: "Copy path" }));
  expect(await navigator.clipboard.readText()).toBe(RELEASE.path);
  expect(row.isConnected).toBe(true);
  expect(row.getAttribute("aria-current")).toBe("true");
  await user.click(screen.getByRole("button", { name: /^commit/ }));
  expect(details("commit")).toBeTruthy();
  expect(row.getAttribute("aria-current")).toBeNull();
});

it("closes the details with Back or Escape, and goes back to the row", async () => {
  const user = await open();
  const row = screen.getByRole("button", { name: /^release/ });
  await user.click(row);
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.queryByRole("article")).toBeNull();
  expect(document.activeElement).toBe(row);
  await user.click(row);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("article")).toBeNull();
});

it("filters the kind that shows as you type; Escape clears that before it closes the details", async () => {
  const user = await open();
  await user.click(screen.getByRole("button", { name: /^release/ }));
  const search = screen.getByRole<HTMLInputElement>("searchbox", { name: "Filter skills" });
  expect(search.placeholder).toBe("Filter 2 skills");
  await user.type(search, "COMMIT");
  expect(within(page()).queryByRole("button", { name: /^release/ })).toBeNull();
  expect(within(page()).getByRole("button", { name: /^commit/ })).toBeTruthy();
  expect(details("release")).toBeTruthy();
  await user.type(search, "x");
  expect(screen.getByText("Nothing here has “COMMITx”.")).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(within(page()).getByRole("button", { name: /^release/ })).toBeTruthy();
  expect(details("release")).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("article")).toBeNull();
});

it("shows the other kinds the same way, in plain words", async () => {
  const user = await open();
  await user.click(kind(/^Tools/));
  const tools = screen.getByRole("region", { name: "Tools: Claude Code" });
  await user.click(within(tools).getByRole("button", { name: /^Bash/ }));
  expect(within(details("Bash")).getByText("Run shell commands")).toBeTruthy();
  await user.click(kind(/^Hooks/));
  expect(screen.queryByRole("article")).toBeNull();
  const hook = screen.getByRole("button", { name: /^Before a tool runs: Bash/ });
  expect(within(hook).getByText("Off")).toBeTruthy();
  await user.click(hook);
  const shown = details("Before a tool runs: Bash");
  expect(within(shown).getByText("./check.sh").tagName).toBe("CODE");
  expect(within(shown).getByText(".claude/settings.json")).toBeTruthy();
  await user.click(kind(/^MCP servers/));
  expect(screen.getByText("Servers that give your agents more tools show here.")).toBeTruthy();
});

it("shows an MCP server's facts", async () => {
  listing.mcp_servers = [
    {
      ...at,
      ...{ file: ".mcp.json", path: "/src/my-app/.mcp.json", name: "tickets", transport: "stdio" },
      ...{ target: "npx", env: ["TICKETS_KEY"], headers: [], tools: ["read", "write"], on: true },
    },
  ];
  const user = await open();
  await user.click(kind(/^MCP servers/));
  await user.click(screen.getByRole("button", { name: /^tickets/ }));
  const facts = within(details("tickets")).getAllByRole("definition").map((each) => each.textContent);
  expect(facts).toEqual(["npx", "read and write", "TICKETS_KEY"]);
});

it("shows an instruction file's text, its frontmatter as code", async () => {
  const user = await open();
  await user.click(kind(/^Instructions/));
  const row = screen.getByRole("button", { name: /^AGENTS\.md/ });
  expect(within(row).getByText("Read by Claude Code")).toBeTruthy();
  await user.click(row);
  expect((await screen.findByText("pnpm")).tagName).toBe("CODE");
  expect(screen.getByText("globs: src/**").tagName).toBe("CODE");
  expect(call).toHaveBeenCalledWith(
    "GET",
    "/api/inventory/instruction?project=my-app&path=%2Fsrc%2Fmy-app%2FAGENTS.md",
  );
});

it("shows a role, and opens it on the Roles page", async () => {
  const user = await open();
  await user.click(kind(/^Roles/));
  await user.click(screen.getByRole("button", { name: /^spec writer/ }));
  const facts = within(details("spec writer")).getAllByRole("definition").map((each) => each.textContent);
  expect(facts).toEqual(["Read", "release", "ship"]);
  await user.click(screen.getByRole("button", { name: "Open in Roles" }));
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
  await waitFor(() => expect(kind(/^Skills/).textContent).toBe("Skills 1"));
});

const field = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });

async function edit() {
  const user = await open();
  await user.click(screen.getByRole("button", { name: /^release/ }));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Edit" }).disabled).toBe(false));
  await user.click(screen.getByRole("button", { name: "Edit" }));
  return user;
}

it("edits a skill's fields and text, and saves them to its file", async () => {
  const user = await edit();
  expect(await screen.findByRole("toolbar", { name: "Formatting" })).toBeTruthy();
  expect(await screen.findByRole("heading", { name: "Release", level: 1 })).toBeTruthy();
  await user.clear(field("Description"));
  await user.type(field("Description"), "Ships it.");
  await user.click(screen.getByRole("button", { name: "Markdown" }));
  // The editor's own Markdown never shows where nothing changed.
  expect(field("Markdown").value).toBe(TEXT);
  await user.type(field("Markdown"), "Then stop.");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(post).toHaveBeenCalledWith("save", {
    ...{ project: "my-app", path: RELEASE.path, version: "v1" },
    ...{ name: "release", description: "Ships it.", text: `${TEXT}Then stop.` },
  });
  expect(await screen.findByRole("button", { name: "Edit" })).toBeTruthy();
});

it("keeps what you wrote while you look at another, and Escape doesn't close it", async () => {
  const user = await edit();
  await user.type(field("Description"), " Fast.");
  await user.keyboard("{Escape}");
  expect(field("Description").value).toBe("Cuts a release. Fast.");
  await user.click(screen.getByRole("button", { name: /^commit/ }));
  await user.click(screen.getByRole("button", { name: /^release/ }));
  expect(field("Description").value).toBe("Cuts a release. Fast.");
});

it("says what is wrong at its field, and keeps what you wrote", async () => {
  const user = await edit();
  post.mockRejectedValueOnce(new Error("name: 'a b' must be lowercase letters, digits and dashes"));
  await user.clear(field("Name"));
  await user.type(field("Name"), "a b");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "'a b' must be lowercase letters, digits and dashes",
  );
  expect(field("Name").getAttribute("aria-invalid")).toBe("true");
  expect(field("Name").value).toBe("a b");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
});

it("opens as Markdown a text the writing editor can't hold", async () => {
  const image = "![A plan](plan.png)\n";
  const real = call.getMockImplementation()!;
  call.mockImplementation(async (method: string, path: string, body?: unknown) =>
    path.startsWith("/api/inventory/skill?")
      ? { ...((await real(method, path, body)) as object), text: image }
      : real(method, path, body),
  );
  await edit();
  expect((await screen.findByRole("alert")).textContent).toContain("as Markdown");
  expect(field("Markdown").value).toBe(image);
});

it("does not edit a skill with a token in it", async () => {
  locked = true;
  await edit();
  expect(screen.getByRole("alert").textContent).toContain("token");
  expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
});

it("only reads yours, and copies it into the project", async () => {
  const user = await open();
  await user.click(screen.getByRole("button", { name: /^commit/ }));
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  post.mockRejectedValueOnce(new Error("name: 'commit' is already in .claude/skills"));
  await user.click(screen.getByRole("button", { name: "Copy to this project" }));
  expect((await screen.findByRole("alert")).textContent).toBe("'commit' is already in .claude/skills");
  await user.click(screen.getByRole("button", { name: "Copy to this project" }));
  expect(post).toHaveBeenLastCalledWith("copy", { project: "my-app", path: MINE.path });
  expect(await screen.findByRole("heading", { name: "release" })).toBeTruthy();
});

it("makes a skill", async () => {
  const user = await open();
  await user.click(screen.getByRole("button", { name: "New skill" }));
  await user.type(field("Name"), "release");
  await user.type(field("Description"), "Cuts it.");
  await user.click(screen.getByRole("button", { name: "Markdown" }));
  await user.type(field("Markdown"), "Do it.");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(post).toHaveBeenCalledWith("save", {
    ...{ project: "my-app", path: null, version: null },
    ...{ name: "release", description: "Cuts it.", text: "Do it." },
  });
  expect(await screen.findByRole("button", { name: "Edit" })).toBeTruthy();
});

it("lists a capability's skill under the app, to read and not to copy", async () => {
  listing.skills.push(
    skill("diagrams/SKILL.md", { source: { kind: "app" }, routable: false, editable: false, harnesses: ["claude", "codex"] }),
  );
  const user = await open();
  const app = screen.getByRole("region", { name: "Skills: Added in the app" });
  await user.click(within(app).getByRole("button", { name: /^diagrams/ }));
  const said = within(details("diagrams"));
  expect(said.getByText("Codex")).toBeTruthy();
  expect(said.queryByRole("button", { name: "Copy to this project" })).toBeNull();
  expect(said.queryByRole("button", { name: "Edit" })).toBeNull();
});
