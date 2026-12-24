// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import { asSkillList, groupOf, type SkillRow } from "../src/renderer/skills/skills";
import { SkillsPanel } from "../src/renderer/skills/SkillsPanel";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { fakeTerminal } from "./fixtures/terminal";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

function skill(name: string, fields: Partial<SkillRow> = {}): SkillRow {
  return {
    name,
    description: `Does ${name}.`,
    tags: [],
    paths: [],
    tokens: 120,
    file: `.claude/skills/${name}/SKILL.md`,
    source: { kind: "repo" },
    trust: "yours",
    claude_only: [],
    usage: { routed: 0, invoked: 0 },
    ...fields,
  };
}

const KIT = {
  kind: "vendored",
  set: "kit",
  upstream: "https://example.com/kit.git",
  commit: "0123abcd",
};

function listing(project = "my-app") {
  return {
    project,
    skills: [
      skill("check", {
        paths: ["src/**"],
        tags: ["ci"],
        claude_only: ["paths"],
        usage: { routed: 2, invoked: 5 },
      }),
      skill("mine", { file: "~/mine/SKILL.md", source: { kind: "user" } }),
      skill("tdd", {
        file: ".agents/skills/vendor/kit/tdd/SKILL.md",
        source: KIT,
        trust: "reviewed",
        usage: { routed: 1, invoked: 0 },
      }),
      skill("deploy", {
        file: ".agents/skills/vendor/kit/deploy/SKILL.md",
        source: KIT,
        trust: "unreviewed",
      }),
    ],
    problems: [{ file: ".agents/skills/broken/SKILL.md", reason: "no frontmatter" }],
  };
}

let call: ReturnType<typeof vi.fn>;

beforeEach(() => {
  call = vi.fn(async (_method: string, path: string) =>
    listing(new URLSearchParams(path.split("?")[1]).get("project") ?? ""),
  );
  const state = live([agent("lead-1a2b")]);
  state.projects.push({ name: "api", path: "~/src/api", base_branch: "main", agents: [] });
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    forge: noForge(),
    dictation: fakeDictation().api,
    issues: noIssues(),
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      watchEvents: () => () => {},
      watchChat: () => () => {},
      call: call as unknown as typeof window.openfleet.agentd.call,
      current: async () => state,
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: noGit(),
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

describe("skills helpers", () => {
  it("groups by source, a vendored skill by its set", () => {
    expect(groupOf(skill("a"))).toBe("Repo");
    expect(groupOf(skill("a", { source: { kind: "user" } }))).toBe("User");
    expect(groupOf(skill("a", { source: KIT }))).toBe("Vendored: kit");
  });

  it("reads only a body with skills", () => {
    expect(asSkillList(null)).toBeNull();
    expect(asSkillList({ skills: "x" })).toBeNull();
    expect(asSkillList({ project: "my-app", skills: [] })?.problems).toEqual([]);
  });
});

describe("SkillsPanel", () => {
  it("lists the first project's skills by source, with trust and usage", async () => {
    render(<SkillsPanel />);
    const repo = await screen.findByRole("table", { name: "Repo" });
    const check = within(repo).getByRole("row", { name: /check/ });
    expect(within(check).getByText("yours")).toBeTruthy();
    expect(within(check).getByText("2")).toBeTruthy(); // routed
    expect(within(check).getByText("5")).toBeTruthy(); // invoked
    expect(screen.getByRole("table", { name: "User" })).toBeTruthy();
    const kit = screen.getByRole("table", { name: "Vendored: kit" });
    const deploy = within(kit).getByRole("row", { name: /deploy/ });
    expect(within(deploy).getByText("unreviewed")).toBeTruthy();
    expect(call).toHaveBeenCalledWith("GET", "/api/skills?project=my-app");
  });

  it("reads another project's when it is picked", async () => {
    const user = userEvent.setup();
    render(<SkillsPanel />);
    await screen.findByRole("table", { name: "Repo" });
    await user.selectOptions(screen.getByLabelText("Project"), "api");
    expect(call).toHaveBeenLastCalledWith("GET", "/api/skills?project=api");
  });

  it("filters by text and by trust", async () => {
    const user = userEvent.setup();
    render(<SkillsPanel />);
    await screen.findByRole("table", { name: "Repo" });
    await user.type(screen.getByLabelText("Filter"), "TDD");
    expect(screen.queryByRole("table", { name: "Repo" })).toBeNull();
    expect(screen.getByRole("row", { name: /tdd/ })).toBeTruthy();
    await user.clear(screen.getByLabelText("Filter"));
    await user.selectOptions(screen.getByLabelText("Trust"), "unreviewed");
    expect(screen.getByRole("row", { name: /deploy/ })).toBeTruthy();
    expect(screen.queryByRole("row", { name: /check|mine|tdd/ })).toBeNull();
    await user.type(screen.getByLabelText("Filter"), "nothing like it");
    expect(screen.getByText("No skill matches.")).toBeTruthy();
  });

  it("shows a skill's details", async () => {
    const user = userEvent.setup();
    render(<SkillsPanel />);
    await screen.findByRole("table", { name: "Repo" });
    await user.click(screen.getByRole("button", { name: "check" }));
    const details = screen.getByRole("region", { name: "check" });
    expect(within(details).getByText("Does check.")).toBeTruthy();
    expect(within(details).getByText("src/**")).toBeTruthy();
    expect(within(details).getByText("ci")).toBeTruthy();
    expect(within(details).getByText(".claude/skills/check/SKILL.md")).toBeTruthy();
    expect(within(details).getByText(/about 120 tokens/)).toBeTruthy();
    expect(within(details).getByText(/Claude Code only: paths/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "tdd" }));
    const tdd = screen.getByRole("region", { name: "tdd" });
    expect(within(tdd).getByText("https://example.com/kit.git")).toBeTruthy();
    expect(within(tdd).getByText("0123abcd")).toBeTruthy();
  });

  it("lists the skills that could not be read", async () => {
    render(<SkillsPanel />);
    const problems = await screen.findByRole("list", { name: "Skills that could not be read" });
    expect(within(problems).getByText(/broken\/SKILL.md/)).toBeTruthy();
    expect(within(problems).getByText(/no frontmatter/)).toBeTruthy();
  });

  it("says when there is no project, and when the listing fails", async () => {
    window.openfleet.agentd.current = async () => live([], { projects: [] });
    render(<SkillsPanel />);
    expect(await screen.findByText(/No project yet/)).toBeTruthy();
    expect(call).not.toHaveBeenCalled();
    cleanup();
    window.openfleet.agentd.current = async () => live([]);
    call.mockRejectedValue(new Error("agentd is not reachable"));
    render(<SkillsPanel />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/not reachable/);
  });
});
