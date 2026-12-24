// @vitest-environment jsdom
// The Issues view: every source's issues in one list, the filters, an issue's detail with Start a
// chat and Open chat, and connecting Linear.

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ListedIssue, TrackerSettings, TrackersState } from "../src/main/trackers";
import { IssuesPanel } from "../src/renderer/issues/IssuesPanel";
import type { TabId } from "../src/renderer/layout/model";
import { RevealContext } from "../src/renderer/layout/reveal";
import { selectedAgent } from "../src/renderer/session/selection";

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
  statuses: [],
  me: null,
  syncedAt: 1,
  stale: false,
  delayed: false,
  error,
  warnings: [],
  agentsWrite: false,
  scope: kind,
  unmapped: [],
});

const SETTINGS: TrackerSettings = {
  github: { on: true, agentsWrite: false, status: null },
  linear: { on: false, team: null, agentsWrite: false },
  local: { agentsWrite: true },
  columns: ["Backlog", "Done"],
  statusColumns: {},
};

let tracked: TrackersState;
let changed: () => void;
let saveSettings: ReturnType<typeof vi.fn>;
let saveLinearKey: ReturnType<typeof vi.fn>;
let refresh: ReturnType<typeof vi.fn>;
let reveal: ReturnType<typeof vi.fn<(id: TabId) => void>>;
let startChat: ReturnType<typeof vi.fn<(issue: ListedIssue, workflow: string | null) => void>>;

beforeEach(() => {
  tracked = {
    sources: [source("github"), source("local")],
    issues: [
      issue("12", {
        title: "Login fails",
        labels: ["bug"],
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
    problem: null,
    columns: ["Backlog", "Done"],
    moves: [],
  };
  saveSettings = vi.fn(async () => null);
  saveLinearKey = vi.fn(async () => null);
  refresh = vi.fn(async () => null);
  reveal = vi.fn<(id: TabId) => void>();
  startChat = vi.fn<(issue: ListedIssue, workflow: string | null) => void>();
  window.openfleet = {
    ...window.openfleet,
    issues: {
      state: async () => tracked,
      onChange: (callback: () => void) => {
        changed = callback;
        return () => {};
      },
      refresh,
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
      <IssuesPanel onStartChat={startChat} />
    </RevealContext.Provider>,
  );
}

const listed = () =>
  within(screen.getByRole("list", { name: "Issues" }))
    .getAllByRole("button")
    .map((row) => row.querySelector(".ui-list-title")?.textContent);

describe("IssuesPanel", () => {
  it("lists the open issues of every source, each marked with its source", async () => {
    show();
    await screen.findByRole("list", { name: "Issues" });
    expect(listed()).toEqual(["Login fails", "Write the docs"]);
    const login = screen.getByRole("button", { name: /Login fails/ });
    expect(login.textContent).toContain("GitHub");
    expect(login.textContent).toContain("Todo");
    const docs = screen.getByRole("button", { name: /Write the docs/ });
    expect(docs.textContent).toContain("Local");
    expect(docs.textContent).toContain("1/3");
    expect(docs.textContent).toContain("Chat");
  });

  it("filters by state, by chat and by source", async () => {
    show();
    await screen.findByRole("list", { name: "Issues" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Closed" }));
    expect(listed()).toEqual(["Old crash"]);
    await user.click(screen.getByRole("button", { name: "With a chat" }));
    expect(listed()).toEqual(["Write the docs"]);
    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.click(screen.getByRole("checkbox", { name: /GitHub/ }));
    expect(listed()).toEqual(["Write the docs"]);
    await user.click(screen.getByRole("checkbox", { name: /Local/ }));
    expect(screen.getByText("No issues match the filters.")).toBeTruthy();
  });

  it("shows the open issues assigned to you in their own source", async () => {
    tracked.sources[0] = { ...source("github"), me: "dev-one" };
    tracked.issues[0] = { ...tracked.issues[0]!, assignees: ["dev-one"] };
    tracked.issues[1] = { ...tracked.issues[1]!, assignees: ["dev-one"] }; // local: only a name
    tracked.issues[2] = { ...tracked.issues[2]!, assignees: ["dev-one"] }; // closed
    show();
    await screen.findByRole("list", { name: "Issues" });
    await userEvent.setup().click(screen.getByRole("button", { name: "Assigned to me" }));
    expect(listed()).toEqual(["Login fails"]);
  });

  it("says why a source can't be read", async () => {
    tracked.sources[0] = source("github", "Sign in with `gh auth login`.");
    show();
    expect(await screen.findByText("Sign in with `gh auth login`.")).toBeTruthy();
  });

  it("starts a chat from an issue's detail, with Debug for a bug", async () => {
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Login fails/ }));
    const detail = screen.getByRole("region", { name: "#12 Login fails" });
    // The body is text: its markup is shown, never made.
    expect(within(detail).getByText("Steps: <b>sign in</b>")).toBeTruthy();
    expect(within(detail).queryByRole("button", { name: "Open chat" })).toBeNull();
    await user.click(within(detail).getByRole("button", { name: "Start a chat for this issue" }));
    expect(startChat).toHaveBeenCalledWith(tracked.issues[0], "debug");
  });

  it("opens the chat an issue already has, and still starts another", async () => {
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Write the docs/ }));
    const detail = screen.getByRole("region", { name: "T-1 Write the docs" });
    await user.click(within(detail).getByRole("button", { name: "Open chat" }));
    expect(selectedAgent()).toBe("lead-1");
    expect(reveal).toHaveBeenCalledWith("chat");
    await user.click(within(detail).getByRole("button", { name: "Start a chat for this issue" }));
    expect(startChat).toHaveBeenCalledWith(tracked.issues[1], null);
  });

  it("reads the issues again when the trackers change", async () => {
    show();
    await screen.findByRole("list", { name: "Issues" });
    tracked = { ...tracked, issues: [...tracked.issues, issue("ENG-4", { source: "linear" })] };
    await act(async () => changed());
    await waitFor(() => expect(listed()).toContain("Issue ENG-4"));
  });

  it("connects a Linear team when Linear is off", async () => {
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Connect Linear…" }));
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

  it("offers no Linear connection once Linear is a source", async () => {
    tracked.sources.push(source("linear"));
    show();
    await screen.findByRole("list", { name: "Issues" });
    expect(screen.queryByRole("button", { name: "Connect Linear…" })).toBeNull();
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
      ],
      issues: [
        issue("12", { repo: "frontend", title: "Dark theme" }),
        issue("12", { repo: "backend", title: "Rate limit" }),
      ],
      links: [],
    };
    const moveTo = vi.fn(async () => "saved");
    Object.assign(window.openfleet.issues, { moveTo });
    render(
      <RevealContext.Provider value={reveal}>
        <IssuesPanel onStartChat={startChat} />
      </RevealContext.Provider>,
    );
    const list = await screen.findByRole("list", { name: "Issues" });
    expect(within(list).getByText(/^frontend #12/)).toBeTruthy();
    const sources = within(screen.getByRole("list", { name: "Sources" }));
    expect(sources.getAllByRole("listitem").map((item) => item.textContent?.trim())).toEqual([
      "GitHub · backend1",
      "GitHub · frontend1frontend can't be reached.",
      "Local0",
    ]);
    await userEvent.click(sources.getByLabelText(/backend/));
    expect(within(list).queryByText("Rate limit")).toBeNull();
    await userEvent.click(within(list).getByText("Dark theme"));
    expect(screen.getByRole("region", { name: "frontend #12 Dark theme" })).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText("Column"), "Done");
    expect(moveTo).toHaveBeenCalledWith("github", "12", "Done", "frontend");
  });
});
