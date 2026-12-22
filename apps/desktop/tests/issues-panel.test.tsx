// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { IssueDetailResult } from "../src/main/assign";
import type { PullsResult } from "../src/main/forge";
import type { IssuesResult, IssueSummary } from "../src/main/issues";
import type { ServiceStatus } from "../src/main/service";
import { IssuesPanel } from "../src/renderer/issues/IssuesPanel";
import type { PanelId } from "../src/renderer/layout/model";
import { RevealContext } from "../src/renderer/layout/reveal";
import { onSelectAgent } from "../src/renderer/session/selection";
import type { LiveState } from "../src/renderer/tasks/state";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { fakeTerminal } from "./fixtures/terminal";
import { noRelease } from "./fixtures/release";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

function issue(number: number, fields: Partial<IssueSummary> = {}): IssueSummary {
  return {
    key: String(number),
    title: `Issue ${number}`,
    url: `https://github.com/my-org/my-app/issues/${number}`,
    labels: [],
    assignees: [],
    milestone: null,
    blockedBy: [],
    ...fields,
  };
}

const ISSUES: IssuesResult = {
  ok: true,
  host: "github.com",
  me: "dev-one",
  issues: [
    issue(12, { title: "Login fails", milestone: "v1.0", labels: ["bug"], assignees: ["dev-one"] }),
    issue(14, { title: "Dark theme", milestone: "v1.0", blockedBy: ["12"] }),
    issue(15, { title: "Flaky test", labels: ["bug"] }),
  ],
};

let current: LiveState | null;
let readIssues: ReturnType<typeof vi.fn<(project: string) => Promise<IssuesResult>>>;
let reveal: ReturnType<typeof vi.fn<(id: PanelId) => void>>;

beforeEach(() => {
  current = null;
  readIssues = vi.fn(async () => ISSUES);
  reveal = vi.fn<(id: PanelId) => void>();
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    dictation: fakeDictation().api,
    issues: noIssues(),
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      call: async () => ({}),
      current: async () => current,
      watchEvents: () => () => {},
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: {
      ...noGit(),
      issues: readIssues,
      pulls: async (): Promise<PullsResult> => ({
        ok: true,
        host: "github.com",
        pulls: [
          {
            branch: "orch/issue-12-1a2b",
            number: 7,
            title: "Fix login",
            url: "https://github.com/my-org/my-app/pull/7",
            draft: false,
            checks: "passed",
            unresolved: 0,
          },
        ],
      }),
    },
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

const TASK = agent("issue-12-1a2b", { name: "issue-12", role: "lead", status: "running" });

function show(state: LiveState) {
  current = state;
  return render(
    <RevealContext.Provider value={reveal}>
      <IssuesPanel />
    </RevealContext.Provider>,
  );
}

const titles = (group: HTMLElement) =>
  within(group)
    .queryAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

describe("IssuesPanel", () => {
  it("waits for the live state", () => {
    render(<IssuesPanel />);
    expect(screen.getByText("Waiting for the service…")).toBeTruthy();
  });

  it("groups the issues by milestone, and by label on demand", async () => {
    show(live([TASK]));
    const v1 = await screen.findByRole("region", { name: "v1.0" });
    expect(readIssues).toHaveBeenCalledWith("my-app");
    expect(titles(v1)).toEqual(["#12 Login fails", "#14 Dark theme"]);
    expect(titles(screen.getByRole("region", { name: "No milestone" }))).toEqual([
      "#15 Flaky test",
    ]);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Group by" }), "label");
    expect(titles(screen.getByRole("region", { name: "bug" }))).toEqual([
      "#12 Login fails",
      "#15 Flaky test",
    ]);
  });

  it("shows an issue's blockers, task, branch and pull request", async () => {
    show(live([TASK]));
    const login = await screen.findByRole("listitem", { name: "#12 Login fails" });
    expect(within(login).getByText("orch/issue-12-1a2b")).toBeTruthy();
    expect((await within(login).findByText("PR #7")).getAttribute("title")).toBe("Fix login");
    const theme = screen.getByRole("listitem", { name: "#14 Dark theme" });
    expect(within(theme).getByText("Blocked by #12")).toBeTruthy();
  });

  it("opens the task's session from its badge", async () => {
    show(live([TASK]));
    const selected: string[] = [];
    const stop = onSelectAgent((id) => selected.push(id));
    await userEvent.click(await screen.findByRole("button", { name: "Open issue-12's session" }));
    expect(selected).toEqual(["issue-12-1a2b"]);
    expect(reveal).toHaveBeenCalledWith("session");
    stop();
  });

  it("filters to my issues, the agent-ready ones and the unblocked ones", async () => {
    show(live([TASK]));
    await screen.findByRole("region", { name: "v1.0" });
    const shown = () => screen.queryAllByRole("listitem").map((i) => i.getAttribute("aria-label"));
    await userEvent.click(screen.getByRole("checkbox", { name: "Assigned to me" }));
    expect(shown()).toEqual(["#12 Login fails"]);
    await userEvent.click(screen.getByRole("checkbox", { name: "Assigned to me" }));
    // #12 has a task already, and #14 is blocked.
    await userEvent.click(screen.getByRole("checkbox", { name: "Agent-ready" }));
    expect(shown()).toEqual(["#15 Flaky test"]);
    await userEvent.click(screen.getByRole("checkbox", { name: "Agent-ready" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Not blocked" }));
    expect(shown()).toEqual(["#12 Login fails", "#15 Flaky test"]);
  });

  it("assigns an issue with no task: New task opens from the issue read again", async () => {
    const readIssue = vi.fn(
      async (): Promise<IssueDetailResult> => ({
        ok: true,
        issue: {
          key: "15",
          title: "Flaky test",
          body: "Fails one run in ten.",
          url: "https://github.com/my-org/my-app/issues/15",
          refusal: null,
          readOnly: false,
        },
      }),
    );
    window.openfleet.git.issue = readIssue;
    show(live([TASK]));
    const login = await screen.findByRole("listitem", { name: "#12 Login fails" });
    // #12 has its task already.
    expect(within(login).queryByRole("button", { name: "Assign to agent" })).toBeNull();
    const flaky = screen.getByRole("listitem", { name: "#15 Flaky test" });
    await userEvent.click(within(flaky).getByRole("button", { name: "Assign to agent" }));
    expect(readIssue).toHaveBeenCalledWith("my-app", "15");
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    expect(within(dialog).getByText("From issue #15: Flaky test")).toBeTruthy();
  });

  it("says why an issue can't be assigned when it can't be read", async () => {
    window.openfleet.git.issue = async () => ({ ok: false, error: "Run gh auth login." });
    show(live([]));
    const flaky = await screen.findByRole("listitem", { name: "#15 Flaky test" });
    await userEvent.click(within(flaky).getByRole("button", { name: "Assign to agent" }));
    expect((await screen.findByRole("status")).textContent).toBe("Run gh auth login.");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says why the issues can't be read", async () => {
    readIssues.mockResolvedValue({ ok: false, error: "Run gh auth login." });
    show(live([]));
    expect(await screen.findByText("Run gh auth login.")).toBeTruthy();
  });

  it("switches between projects", async () => {
    const state = live([]);
    state.projects.push({
      name: "other-app",
      path: "/work/other-app",
      base_branch: "main",
      agents: [],
    });
    show(state);
    await screen.findByRole("region", { name: "v1.0" });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Project" }), "other-app");
    await waitFor(() => expect(readIssues).toHaveBeenLastCalledWith("other-app"));
  });
});

describe("IssuesPanel with a Linear team", () => {
  const LINEAR: IssuesResult = {
    ok: true,
    host: "linear.app",
    me: "dev-one",
    issues: [
      {
        key: "ENG-12",
        title: "Login fails",
        url: "https://linear.app/my-team/issue/ENG-12",
        labels: [],
        assignees: [],
        milestone: null,
        blockedBy: [],
      },
      {
        key: "ENG-14",
        title: "Dark theme",
        url: "https://linear.app/my-team/issue/ENG-14",
        labels: [],
        assignees: [],
        milestone: null,
        blockedBy: ["ENG-12"],
      },
    ],
  };

  it("shows the team's issues by identifier, with an issue-ENG-12 lead as its task", async () => {
    window.openfleet.git.issueSource = async () => ({ kind: "linear", team: "ENG" });
    readIssues.mockResolvedValue(LINEAR);
    const lead = agent("issue-eng-12-1a2b", { name: "issue-ENG-12", role: "lead" });
    show(live([lead]));
    const login = await screen.findByRole("listitem", { name: "ENG-12 Login fails" });
    expect(within(login).getByRole("button", { name: "Open issue-ENG-12's session" })).toBeTruthy();
    const theme = screen.getByRole("listitem", { name: "ENG-14 Dark theme" });
    expect(within(theme).getByText("Blocked by ENG-12")).toBeTruthy();
    expect((screen.getByRole("combobox", { name: "Issues from" }) as HTMLSelectElement).value).toBe(
      "linear",
    );
    expect((screen.getByRole("textbox", { name: "Team" }) as HTMLInputElement).value).toBe("ENG");
  });

  it("keeps a Linear team for the project, then reads the issues again", async () => {
    const setIssueSource = vi.fn(async () => {});
    window.openfleet.git.setIssueSource = setIssueSource;
    show(live([]));
    await screen.findByRole("region", { name: "v1.0" });
    readIssues.mockResolvedValue(LINEAR);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Issues from" }), "linear");
    // Choosing Linear keeps nothing until there is a team.
    expect(setIssueSource).not.toHaveBeenCalled();
    await userEvent.type(screen.getByRole("textbox", { name: "Team" }), "eng");
    await userEvent.click(screen.getByRole("button", { name: "Use team" }));
    expect(setIssueSource).toHaveBeenCalledWith("my-app", { kind: "linear", team: "ENG" });
    expect(await screen.findByRole("listitem", { name: "ENG-12 Login fails" })).toBeTruthy();
    expect(readIssues).toHaveBeenCalledTimes(2);

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Issues from" }), "host");
    expect(setIssueSource).toHaveBeenLastCalledWith("my-app", { kind: "host" });
  });

  it("says when a team key isn't one, and keeps nothing", async () => {
    const setIssueSource = vi.fn(async () => {});
    window.openfleet.git.setIssueSource = setIssueSource;
    show(live([]));
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "Issues from" }),
      "linear",
    );
    await userEvent.type(screen.getByRole("textbox", { name: "Team" }), "my team");
    await userEvent.click(screen.getByRole("button", { name: "Use team" }));
    expect((await screen.findByRole("status")).textContent).toBe(
      "MY TEAM isn't a Linear team key, such as ENG.",
    );
    expect(setIssueSource).not.toHaveBeenCalled();
  });

  it("assigns a Linear issue by its identifier", async () => {
    window.openfleet.git.issueSource = async () => ({ kind: "linear", team: "ENG" });
    readIssues.mockResolvedValue(LINEAR);
    const readIssue = vi.fn(
      async (): Promise<IssueDetailResult> => ({
        ok: true,
        issue: {
          key: "ENG-12",
          title: "Login fails",
          body: "Steps.",
          url: "https://linear.app/my-team/issue/ENG-12",
          refusal: null,
          readOnly: true,
        },
      }),
    );
    window.openfleet.git.issue = readIssue;
    show(live([]));
    const login = await screen.findByRole("listitem", { name: "ENG-12 Login fails" });
    await userEvent.click(within(login).getByRole("button", { name: "Assign to agent" }));
    expect(readIssue).toHaveBeenCalledWith("my-app", "ENG-12");
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    expect(within(dialog).getByText("From issue ENG-12: Login fails")).toBeTruthy();
  });
});
