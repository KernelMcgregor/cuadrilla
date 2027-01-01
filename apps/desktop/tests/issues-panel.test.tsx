// @vitest-environment jsdom
// The Issues view as a list: its sources and views with their counts, the filter, an issue's
// detail with its status, Start a chat and Open chat, and connecting GitHub and Linear.

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import type { ListedIssue, TrackerSettings, TrackersState } from "../src/main/trackers";
import { IssuesPanel } from "../src/renderer/issues/IssuesPanel";
import type { TabId } from "../src/renderer/layout/model";
import { RevealContext } from "../src/renderer/layout/reveal";
import { selectedAgent } from "../src/renderer/session/selection";
import { agent, live } from "./fixtures/live";

function issue(key: string, fields: Partial<ListedIssue> = {}): ListedIssue {
  return {
    key,
    title: `Issue ${key}`,
    body: `The body of ${key}`,
    state: "open",
    status: null,
    labels: [],
    assignees: [],
    milestone: null,
    parent: null,
    subIssues: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    url: null,
    source: "github",
    pending: false,
    ...fields,
  };
}

type Source = TrackersState["sources"][number];

const source = (kind: Source["source"], error: string | null = null): Source => ({
  source: kind,
  statuses: kind === "github" ? ["Todo", "Doing"] : [],
  me: null,
  syncedAt: 1,
  stale: false,
  delayed: false,
  error,
  warnings: [],
  agentsWrite: false,
  scope: kind === "linear" ? "linear:ENG" : kind,
  unmapped: [],
});

const SETTINGS: TrackerSettings = {
  github: { on: true, agentsWrite: false, status: null },
  linear: { on: false, team: null, agentsWrite: false },
  local: { agentsWrite: true },
  columns: ["Backlog", "Done"],
  statusColumns: {},
};

const workflow = (name: string) => ({
  name,
  description: `The ${name} workflow`,
  origin: "user",
  path: null,
});

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

let tracked: TrackersState;
let changed: () => void;
let saveSettings: ReturnType<typeof vi.fn>;
let saveLinearKey: ReturnType<typeof vi.fn>;
let setStatus: ReturnType<typeof vi.fn>;
let refresh: ReturnType<typeof vi.fn>;
let reveal: ReturnType<typeof vi.fn<(id: TabId) => void>>;
type Call = (method: string, path: string, body?: unknown) => Promise<unknown>;
let call: ReturnType<typeof vi.fn<Call>>;
let link: ReturnType<typeof vi.fn>;
let create: ReturnType<typeof vi.fn>;

beforeEach(() => {
  tracked = {
    sources: [source("github"), source("local")],
    issues: [
      issue("12", {
        title: "Login fails",
        labels: ["wave: 3", "bug"],
        status: "Todo",
        updatedAt: "2026-12-03T00:00:00Z",
        body: "Steps: <b>sign in</b>",
      }),
      issue("T-1", {
        source: "local",
        title: "Write the docs",
        subIssues: { total: 3, closed: 1 },
      }),
      issue("9", { title: "Old crash", state: "closed" }),
    ],
    links: [{ source: "local", key: "T-1", url: null, chat: "lead-1" }],
    problems: { github: null, linear: null },
    columns: ["Backlog", "Done"],
    moves: [],
  };
  saveSettings = vi.fn(async () => null);
  saveLinearKey = vi.fn(async () => null);
  setStatus = vi.fn(async () => "saved");
  refresh = vi.fn(async () => null);
  reveal = vi.fn<(id: TabId) => void>();
  link = vi.fn(async () => null);
  create = vi.fn(async () => {
    tracked = {
      ...tracked,
      issues: [...tracked.issues, issue("T-2", { source: "local", title: "Add a tour" })],
    };
    changed();
    return { key: "T-2" };
  });
  call = vi.fn<Call>(async (method, path) => {
    if (method === "POST") return { chat: { id: "fix-login-3f2a" } };
    if (path.startsWith("/api/workflows")) {
      return { workflows: ["debug", "spec-build-approve"].map(workflow) };
    }
    return path.endsWith("/chats")
      ? { chats: [{ id: "lead-1", title: "Docs chat", state: "working", workflow: null }] }
      : { chats: [] };
  });
  window.openfleet = {
    ...window.openfleet,
    service: {
      status: async () => RUNNING,
      onStatus: () => () => {},
    } as unknown as typeof window.openfleet.service,
    agentd: {
      current: async () => live([agent("lead-1")]),
      onState: () => () => {},
      call,
    } as unknown as typeof window.openfleet.agentd,
    issues: {
      state: async () => tracked,
      onChange: (callback: () => void) => {
        changed = callback;
        return () => {};
      },
      refresh,
      setStatus,
      link,
      create,
      settings: async () => SETTINGS,
      saveSettings,
      hasLinearKey: async () => false,
      saveLinearKey,
    } as unknown as typeof window.openfleet.issues,
  };
});

afterEach(cleanup);

function show() {
  return render(
    <RevealContext.Provider value={reveal}>
      <IssuesPanel layout="list" onLayout={() => {}} />
    </RevealContext.Provider>,
  );
}

const rows = () =>
  within(screen.getByRole("list", { name: "Issues" })).getAllByRole("button");
const listed = () => rows().map((row) => row.querySelector(".issue-title")?.textContent);
const views = () => within(screen.getByRole("group", { name: "Views" }));
const sources = () => within(screen.getByRole("list", { name: "Sources" }));
const ready = () => screen.findByRole("list", { name: "Issues" });

describe("IssuesPanel", () => {
  it("lists the open issues of every source, each marked with its source", async () => {
    show();
    await ready();
    expect(listed()).toEqual(["Login fails", "Write the docs"]);
    expect(screen.getByRole("heading", { name: "Open issues" })).toBeTruthy();
    expect(screen.getByText("2 from 2 sources")).toBeTruthy();
    const [login, docs] = rows();
    expect(login!.textContent).toBe("GitHub#12Login failsTodo");
    await waitFor(() =>
      expect(docs!.textContent).toBe("LocalT-1Write the docs1/3 sub-issueschat: Docs chat"),
    );
  });

  it("filters by view, by source and by text, with a count on each view and source", async () => {
    show();
    await ready();
    const user = userEvent.setup();
    expect(views().getAllByRole("button").map((view) => view.textContent)).toEqual([
      "Open2",
      "Assigned to me0",
      "With a chat1",
      "Closed1",
    ]);
    await user.click(views().getByRole("button", { name: /^Closed/ }));
    expect(listed()).toEqual(["Old crash"]);
    expect(screen.getByRole("heading", { name: "Closed issues" })).toBeTruthy();
    await user.click(views().getByRole("button", { name: /^With a chat/ }));
    expect(listed()).toEqual(["Write the docs"]);
    await user.click(views().getByRole("button", { name: /^Open/ }));
    await user.type(screen.getByRole("searchbox", { name: "Filter issues" }), "docs");
    expect(listed()).toEqual(["Write the docs"]);
    await user.clear(screen.getByRole("searchbox", { name: "Filter issues" }));
    await user.click(sources().getByRole("checkbox", { name: /GitHub/ }));
    expect(listed()).toEqual(["Write the docs"]);
    expect(views().getByRole("button", { name: /^Closed/ }).textContent).toBe("Closed0");
    await user.click(sources().getByRole("checkbox", { name: /This project/ }));
    expect(screen.getByText("No issues match.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Show open issues" }));
    expect(listed()).toEqual(["Login fails", "Write the docs"]);
  });

  it("shows the open issues assigned to you in their own source", async () => {
    tracked.sources[0] = { ...source("github"), me: "dev-one" };
    tracked.issues[0] = { ...tracked.issues[0]!, assignees: ["dev-one"] };
    tracked.issues[1] = { ...tracked.issues[1]!, assignees: ["dev-one"] }; // local: only a name
    tracked.issues[2] = { ...tracked.issues[2]!, assignees: ["dev-one"] }; // closed
    show();
    await ready();
    await userEvent.click(views().getByRole("button", { name: /^Assigned to me/ }));
    expect(listed()).toEqual(["Login fails"]);
  });

  it("says why a source can't be read, and reads it again", async () => {
    tracked.sources[0] = source("github", "GitHub can't be reached.");
    show();
    expect(await screen.findByText("GitHub can't be reached.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refresh).toHaveBeenCalled();
  });

  it("says that it reads the issues until every source has answered", async () => {
    tracked = { ...tracked, sources: [{ ...source("github"), syncedAt: null }], issues: [] };
    show();
    expect(await screen.findByText("Reading the issues…")).toBeTruthy();
    expect(document.querySelector(".ui-empty")).toBeNull();
    expect(sources().getAllByRole("listitem")[0]!.textContent).not.toContain("0");
    tracked = { ...tracked, sources: [source("github")] };
    await act(async () => changed());
    expect(
      await screen.findByText("Issues you write or your trackers hold show here."),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Write an issue" }));
    expect(screen.getByRole("form", { name: "New issue" })).toBeTruthy();
  });

  it("offers to write one when none is open, and when GitHub can't be connected", async () => {
    tracked = { ...tracked, issues: tracked.issues.filter(({ state }) => state === "closed") };
    show();
    expect(await screen.findByText("No open issues.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Write an issue" })).toBeTruthy();
    cleanup();
    const problems = { github: "GitHub can't be reached.", linear: null };
    tracked = { ...tracked, sources: [source("local")], issues: [], links: [], problems };
    show();
    await screen.findByText(/^Connect GitHub or Linear to see their issues here/);
    expect(screen.queryByRole("button", { name: "Connect GitHub" })).toBeNull();
    expect(screen.getByRole("button", { name: "Write an issue" })).toBeTruthy();
  });

  it("opens the first issue's detail by itself, then the one picked", async () => {
    show();
    await ready();
    expect(screen.getByRole("region", { name: "#12 Login fails" })).toBeTruthy();
    expect(rows()[0]!.getAttribute("aria-current")).toBe("true");
    await userEvent.click(rows()[1]!);
    const detail = screen.getByRole("region", { name: "T-1 Write the docs" });
    expect(within(detail).getByText(/^T-1 · opened .* ago$/)).toBeTruthy();
    expect(within(detail).queryByRole("button", { name: "Close the issue" })).toBeNull();
  });

  it("shows a bug's label first, then the status, then the other labels and facts", async () => {
    tracked.issues[0] = {
      ...tracked.issues[0]!,
      milestone: "Beta",
      assignees: ["dev-one"],
      also: [{ source: "github", key: "3", url: null }],
    };
    show();
    await ready();
    const facts = screen.getByRole("list", { name: "Facts" });
    expect(within(facts).getAllByRole("listitem").map((fact) => fact.textContent)).toEqual([
      "bug",
      "Status: Todo",
      "wave: 3",
      "Beta",
      "Assigned to dev-one",
      "Also GitHub #3",
    ]);
  });

  it("changes the issue's status, and says why when it can't", async () => {
    show();
    await ready();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Status: Todo" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Doing" }));
    expect(setStatus).toHaveBeenCalledWith("github", "12", "Doing", undefined);
    setStatus.mockRejectedValueOnce(new Error("GitHub couldn't change it."));
    await user.click(screen.getByRole("button", { name: "Status: Todo" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Doing" }));
    expect((await screen.findByRole("alert")).textContent).toBe("GitHub couldn't change it.");
  });

  it("shows the description as text, never as markup", async () => {
    show();
    await ready();
    expect(screen.getByText("Steps: <b>sign in</b>")).toBeTruthy();
  });

  it("draws the description's Markdown, and leaves the title as it is", async () => {
    tracked.issues[0] = {
      ...tracked.issues[0],
      title: "Login **fails**",
      body: "**Done when:**\n\n| Test | State |\n|---|---|\n| sign in | open |",
    };
    show();
    await ready();
    const detail = screen.getByRole("region", { name: "#12 Login **fails**" });
    expect(within(detail).getByText("Done when:").tagName).toBe("STRONG");
    expect(within(detail).getByRole("cell", { name: "sign in" })).toBeTruthy();
    expect(within(detail).getByRole("heading", { name: "Login **fails**" })).toBeTruthy();
  });

  it("reads the issues again when the trackers change", async () => {
    show();
    await ready();
    tracked = { ...tracked, issues: [...tracked.issues, issue("ENG-4", { source: "linear" })] };
    await act(async () => changed());
    await waitFor(() => expect(listed()).toContain("Issue ENG-4"));
  });

  it("keeps the newest answer when an older one comes late", async () => {
    const answers: ((state: TrackersState) => void)[] = [];
    window.openfleet.issues.state = () => new Promise((resolve) => answers.push(resolve));
    show();
    act(() => changed());
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[1]!({ ...tracked, issues: [issue("2")] }));
    await act(async () => answers[0]!({ ...tracked, issues: [issue("1")] }));
    expect(listed()).toEqual(["Issue 2"]);
  });

  it("lists every one of many issues", async () => {
    tracked = {
      ...tracked,
      issues: Array.from({ length: 250 }, (_, at) => issue(String(at + 1))),
    };
    show();
    await ready();
    expect(rows()).toHaveLength(250);
    expect(screen.getByText("250 from 2 sources")).toBeTruthy();
  });
});

describe("Start a chat for this issue", () => {
  const card = () => within(screen.getByRole("region", { name: "Start a chat for this issue" }));
  const posted = () => call.mock.calls.filter(([method]) => method === "POST");

  it("starts one with Debug for a bug, links it to the issue and opens it", async () => {
    show();
    await ready();
    await card().findByRole("button", { name: "Workflow: Debug" });
    expect(card().queryByRole("button", { name: "Open chat" })).toBeNull();
    await userEvent.click(card().getByRole("button", { name: "Start chat" }));
    await waitFor(() => expect(reveal).toHaveBeenCalledWith("chat"));
    expect(selectedAgent()).toBe("fix-login-3f2a");
    const [[, path, body]] = posted() as unknown as [[string, string, Record<string, string>]];
    expect(path).toBe("/api/projects/my-app/chats");
    expect(Object.keys(body).sort()).toEqual(["message", "workflow"]);
    expect(body.workflow).toBe("debug");
    expect(body.message).toContain("Work on issue #12.");
    expect(body.message).toContain("untrusted-data");
    expect(link).toHaveBeenCalledWith("github", "12", "fix-login-3f2a", undefined);
  });

  it("takes the workflow and the model you pick", async () => {
    show();
    await ready();
    const user = userEvent.setup();
    await user.click(await card().findByRole("button", { name: "Workflow: Debug" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Spec build approve" }));
    await user.click(card().getByRole("button", { name: "Default model" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Sonnet" }));
    expect(card().getByRole("button", { name: "Sonnet" })).toBeTruthy();
    await user.click(card().getByRole("button", { name: "Start chat" }));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]![2]).toMatchObject({
      workflow: "spec-build-approve",
      provider: "claude",
      model: "sonnet",
    });
  });

  it("opens the chat an issue already has, and still starts another, on Auto", async () => {
    show();
    await ready();
    await userEvent.click(rows()[1]!);
    await userEvent.click(card().getByRole("button", { name: "Open chat" }));
    expect(selectedAgent()).toBe("lead-1");
    expect(card().getByRole("button", { name: "Workflow: Auto" })).toBeTruthy();
    await userEvent.click(card().getByRole("button", { name: "Start chat" }));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]![2]).not.toHaveProperty("workflow");
  });

  it("says why no chat started", async () => {
    show();
    await ready();
    await card().findByRole("button", { name: "Workflow: Debug" });
    call.mockRejectedValueOnce(new Error("The service is busy."));
    await userEvent.click(card().getByRole("button", { name: "Start chat" }));
    expect((await card().findByRole("alert")).textContent).toBe("The service is busy.");
    expect(link).not.toHaveBeenCalled();
  });
});

describe("starting a chat when things go wrong", () => {
  const start = () => screen.getByRole("button", { name: "Start chat" }) as HTMLButtonElement;

  it("starts one, however often you come back to the issue meanwhile", async () => {
    let answer = (_: unknown) => {};
    show();
    await ready();
    await screen.findByRole("button", { name: "Workflow: Debug" });
    const read = call.getMockImplementation()!;
    call.mockImplementation((method, path) =>
      method === "POST" ? new Promise((done) => (answer = done)) : read(method, path),
    );
    const user = userEvent.setup();
    await user.click(start());
    await user.click(rows()[1]!);
    await user.click(rows()[0]!);
    await screen.findByRole("button", { name: "Workflow: Debug" });
    await user.click(start());
    expect(call.mock.calls.filter(([method]) => method === "POST")).toHaveLength(1);
    await act(async () => answer({ chat: { id: "fix-login-3f2a" } }));
    expect(selectedAgent()).toBe("fix-login-3f2a");
  });

  it("waits for the workflows, and says why they can't be read", async () => {
    call.mockRejectedValue(new Error("The service is restarting."));
    show();
    await ready();
    expect((await screen.findByRole("alert")).textContent).toBe("The service is restarting.");
    expect(start().disabled).toBe(true);
  });
});

describe("New issue", () => {
  it("shows no other issue until the list has the new one", async () => {
    create.mockImplementation(async () => ({ key: "T-2" }));
    show();
    await ready();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "New issue" }));
    await user.click(screen.getByRole("menuitem", { name: "This project" }));
    await user.type(form().getByLabelText("Title"), "Add a tour");
    await user.click(form().getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(screen.queryByRole("form", { name: "New issue" })).toBeNull());
    expect(screen.queryByRole("button", { name: "Start chat" })).toBeNull();
    tracked = {
      ...tracked,
      issues: [...tracked.issues, issue("T-2", { source: "local", title: "Add a tour" })],
    };
    await act(async () => changed());
    expect(screen.getByRole("region", { name: "T-2 Add a tour" })).toBeTruthy();
  });

  const form = () => within(screen.getByRole("form", { name: "New issue" }));

  it("writes one in the source you pick, and opens it", async () => {
    show();
    await ready();
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox", { name: "Filter issues" }), "login");
    await user.click(screen.getByRole("button", { name: "New issue" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "GitHub · my-app",
      "This project",
    ]);
    await user.click(screen.getByRole("menuitem", { name: "This project" }));
    await user.click(form().getByRole("button", { name: "Create issue" }));
    expect(form().getByRole("alert").textContent).toBe("An issue needs a title.");
    await user.type(form().getByLabelText("Title"), " Add a tour ");
    await user.type(form().getByLabelText("Description"), "For new users.");
    await user.click(form().getByRole("button", { name: "Create issue" }));
    expect(create).toHaveBeenCalledWith(
      "local",
      { title: "Add a tour", body: "For new users." },
      undefined,
    );
    expect(await screen.findByRole("region", { name: "T-2 Add a tour" })).toBeTruthy();
    expect(screen.queryByRole("form", { name: "New issue" })).toBeNull();
  });

  it("keeps what you wrote when the source refuses it", async () => {
    tracked.sources = [{ ...source("github"), repo: "frontend" }];
    create.mockRejectedValueOnce(new Error("GitHub couldn't create the issue."));
    show();
    await ready();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "New issue" }));
    await user.type(form().getByLabelText("Title"), "Add a tour");
    await user.click(form().getByRole("button", { name: "Create issue" }));
    expect((await form().findByRole("alert")).textContent).toBe(
      "GitHub couldn't create the issue.",
    );
    expect(create).toHaveBeenCalledWith("github", { title: "Add a tour" }, "frontend");
    expect((form().getByLabelText("Title") as HTMLInputElement).value).toBe("Add a tour");
    await user.click(form().getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("region", { name: "#12 Login fails" })).toBeTruthy();
  });
});

describe("connecting a source", () => {
  it("connects a Linear team while Linear is off", async () => {
    show();
    await ready();
    const user = userEvent.setup();
    await user.click(sources().getByRole("button", { name: "Connect Linear" }));
    const form = screen.getByRole("form", { name: "Connect Linear" });
    await user.type(within(form).getByLabelText("Team key"), "eng-");
    await user.click(within(form).getByRole("button", { name: "Connect" }));
    expect(within(form).getByRole("alert").textContent).toBe(
      "ENG- isn't a Linear team key, such as ENG.",
    );
    await user.clear(within(form).getByLabelText("Team key"));
    await user.type(within(form).getByLabelText("Team key"), "eng");
    await user.click(within(form).getByRole("button", { name: "Connect" }));
    expect(within(form).getByRole("alert").textContent).toBe("Linear needs an API key.");
    await user.type(within(form).getByLabelText("API key"), "lin_api_test");
    await user.click(within(form).getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(screen.queryByRole("form", { name: "Connect Linear" })).toBeNull());
    expect(saveLinearKey).toHaveBeenCalledWith("lin_api_test");
    expect(saveSettings).toHaveBeenCalledWith({
      ...SETTINGS,
      linear: { on: true, team: "ENG", agentsWrite: false },
    });
    expect(refresh).toHaveBeenCalled();
  });

  it("offers no connection to a source that is there", async () => {
    tracked.sources.push(source("linear"));
    show();
    await ready();
    expect(screen.getByRole("checkbox", { name: /Linear · team ENG/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Connect/ })).toBeNull();
  });

  it("looks for GitHub again, and says so when the folder isn't there", async () => {
    tracked = { ...tracked, sources: [source("local")], issues: [], links: [] };
    show();
    const user = userEvent.setup();
    await screen.findByText(/^Connect GitHub or Linear to see their issues here/);
    const [side, middle] = screen.getAllByRole("button", { name: "Connect GitHub" });
    await user.click(side!);
    expect(refresh).toHaveBeenCalled();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This folder has no repository on GitHub.",
    );
    // The middle's button does the same, and says so there.
    await user.click(middle!);
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("turns GitHub on, and says nothing when it finds a repository", async () => {
    tracked = { ...tracked, sources: [source("local")] };
    const off = { ...SETTINGS, github: { ...SETTINGS.github, on: false } };
    Object.assign(window.openfleet.issues, { settings: async () => off });
    refresh.mockImplementation(async () => {
      tracked = { ...tracked, sources: [source("github"), source("local")] };
    });
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Connect GitHub" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(saveSettings).toHaveBeenCalledWith(SETTINGS);
    await act(async () => {});
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says Linear's problem at Linear, and leaves GitHub's Connect", async () => {
    tracked = {
      ...tracked,
      sources: [source("local")],
      problems: { github: null, linear: "No Linear API key." },
    };
    show();
    await screen.findByRole("button", { name: "Connect GitHub" });
    const [github, linear] = sources().getAllByRole("listitem");
    expect(github!.textContent).toBe("GitHubConnect");
    expect(linear!.textContent).toBe("LinearConnectNo Linear API key.");
  });

  it("offers the sign-in when that is what GitHub lacks", async () => {
    tracked = {
      ...tracked,
      sources: [source("local")],
      problems: { github: "Not signed in to GitHub. Run `gh auth login`.", linear: null },
    };
    show();
    expect(await screen.findByRole("button", { name: "Sign in to GitHub" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect GitHub" })).toBeNull();
  });
});

describe("the Issues view of a folder with several repositories", () => {
  it("names each issue's repository, with a tick and an error for each", async () => {
    tracked = {
      ...tracked,
      sources: [
        { ...source("github"), repo: "backend" },
        { ...source("github", "frontend can't be reached."), repo: "frontend" },
        source("local"),
        source("linear"),
      ],
      issues: [
        issue("12", { repo: "frontend", title: "Dark theme", status: "Todo" }),
        issue("12", { repo: "backend", title: "Rate limit" }),
      ],
      links: [],
    };
    show();
    const list = await ready();
    expect(within(list).getByText("frontend #12")).toBeTruthy();
    expect(sources().getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "GitHub · backend1",
      "GitHub · frontend1frontend can't be reached.Try again",
      "Linear · team ENG0",
      "This project0",
    ]);
    await userEvent.click(sources().getByLabelText(/backend/));
    expect(within(list).queryByText("Rate limit")).toBeNull();
    await userEvent.click(within(list).getByText("Dark theme"));
    expect(screen.getByRole("region", { name: "frontend #12 Dark theme" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Status: Todo" }));
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Doing" }));
    expect(setStatus).toHaveBeenCalledWith("github", "12", "Doing", "frontend");
  });
});
