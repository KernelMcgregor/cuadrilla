// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RELEASES, type ReleaseStatus } from "../src/main/release";
import type { SyncStatus } from "../src/main/pullSync";
import type { ServiceStatus } from "../src/main/service";
import type { ListedIssue } from "../src/main/trackers";
import { App } from "../src/renderer/App";
import { askCommit, useAskedCommit } from "../src/renderer/graph/asked";
import { noteChats } from "../src/renderer/chats/open";
import { closeNewChat } from "../src/renderer/chats/newChatStore";
import { DEFAULT_LAYOUT, type Layout } from "../src/renderer/layout/model";
import { selectAgent, selectedAgent } from "../src/renderer/session/selection";
import type { LiveState } from "../src/renderer/tasks/state";
import { fakeDiagram } from "./fixtures/diagram";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder, MY_APP } from "./fixtures/folder";
import { graph } from "./fixtures/graph";
import { entry } from "./fixtures/record";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { noForge } from "./fixtures/signIn";
import { fakeTerminal } from "./fixtures/terminal";
import { whole, windowOf } from "./fixtures/width";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

let stored: unknown;
let saved: { repo: string; layout: Layout }[];
let current: unknown;
let preview: ReturnType<typeof fakePreview>;
let release: ReleaseStatus;
let releaseListener: ((status: ReleaseStatus) => void) | null;

beforeEach(() => {
  windowOf(1440);
  stored = null;
  saved = [];
  current = null;
  preview = fakePreview();
  release = { state: "idle" };
  releaseListener = null;
  window.openfleet = {
    dictation: fakeDictation().api,
    diagram: fakeDiagram(),
    issues: noIssues(),
    forge: noForge(),
    folder: fakeFolder(),
    service: {
      status: async () => RUNNING,
      onStatus: () => () => {},
    },
    release: {
      status: async () => release,
      onStatus: (callback) => {
        releaseListener = callback;
        return () => {
          releaseListener = null;
        };
      },
      open: vi.fn(async () => {}),
    },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: {
      load: vi.fn(async () => stored),
      save: vi.fn(async (repo: string, layout: unknown) => {
        saved.push({ repo, layout: layout as Layout });
      }),
    },
    agentd: {
      watchEvents: () => () => {},
      watchChat: () => () => {},
      call: vi.fn(async () => ({})),
      current: async () => current,
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: { ...noGit(), head: async () => ({ branch: "main", toPush: null, remote: true }) },
    preview: preview.api,
  };
});

afterEach(whole);
afterEach(() => {
  cleanup();
  noteChats("my-app", []); // one chat left of a test would show the first chat's guide
});

/** The window once the saved layout has loaded, past the New chat it opens on. */
async function renderApp() {
  render(<App />);
  const shell = await screen.findByTestId("shell");
  act(closeNewChat);
  return shell;
}

const tabs = () => screen.getAllByRole("tab").map((tab) => tab.textContent);
const shownTab = () => screen.getByRole("tabpanel").getAttribute("aria-label");
/** A button of the window: a view's in the left bar, whose name a button in the view may share. */
const view = (name: string) => screen.getAllByRole("button", { name })[0];

describe("the window", () => {
  it("opens on New chat, whatever was open last, and keeps the rest of the layout", async () => {
    stored = { ...DEFAULT_LAYOUT, view: "usage", tab: "terminal", sidebar: 333 };
    current = live([agent("lead-1a2b", { role: "lead" })]);
    selectAgent("lead-1a2b");
    render(<App />);
    expect(await screen.findByRole("main", { name: "New chat" })).toBeTruthy();
    expect(view("Chats").getAttribute("aria-current")).toBe("page");
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
    expect(screen.getByRole("separator").getAttribute("aria-valuenow")).toBe("333");
    act(closeNewChat);
    expect(shownTab()).toBe("Terminal");
  });

  it("shows the Terminal with ⌃`, and goes back to where you were", async () => {
    stored = { ...DEFAULT_LAYOUT, tab: "changes" };
    await renderApp();
    await userEvent.click(view("Usage"));
    const press = () => fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true });
    await screen.findByRole("heading", { name: "Usage", level: 2 });

    press();
    await screen.findByRole("tab", { name: "Terminal", selected: true });
    press();
    expect(await screen.findByRole("heading", { name: "Usage", level: 2 })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
  });

  it("leaves New chat, a Terminal saved in front and a dialog well with ⌃`", async () => {
    stored = { ...DEFAULT_LAYOUT, tab: "terminal" };
    current = live([agent("lead-1a2b", { role: "lead" })]);
    await renderApp();
    const press = () => fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true });
    const selected = (name: string) => screen.findByRole("tab", { name, selected: true });
    await selected("Terminal");
    press();
    await selected("Chat");

    await userEvent.click(await screen.findByRole("button", { name: "New chat" }));
    await screen.findByRole("main", { name: "New chat" });
    press();
    await selected("Terminal");
    press();
    await screen.findByRole("main", { name: "New chat" });
    press();
    await selected("Terminal");

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    await screen.findByRole("dialog", { name: "Settings" });
    press();
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    await selected("Terminal");
  });

  it("has the folder on top, the views on the left, the chats and the tabs", async () => {
    await renderApp();
    expect(window.openfleet.layout.load).toHaveBeenCalledWith(MY_APP.path);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("my-app");
    expect(document.title).toBe("my-app · cuadrilla");
    const bar = [...screen.getByRole("navigation", { name: "Views" }).children];
    expect(bar.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Chats",
      "Source control",
      "Issues",
      "Memory",
      "Workflows",
      "Usage",
      "Settings",
    ]);
    expect(view("Chats").getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("region", { name: "Chats" })).toBeTruthy();
    // No chat is open: no preview, no plan.
    expect(tabs()).toEqual(["Chat", "Changes", "Terminal", "Pull request"]);
    expect(shownTab()).toBe("Chat");
    // The grid's own controls are gone.
    expect(screen.queryByRole("button", { name: /^(Move|Reset layout)/ })).toBeNull();
  });

  it("switches the tab, and saves it", async () => {
    await renderApp();
    await userEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    expect(shownTab()).toBe("Terminal");
    await waitFor(() =>
      expect(saved.at(-1)).toEqual({
        repo: MY_APP.path,
        layout: { ...DEFAULT_LAYOUT, tab: "terminal" },
      }),
    );
  });

  it.each(["Source control", "Issues", "Memory", "Workflows", "Usage"])(
    "shows %s in place of the chats, and goes back",
    async (name) => {
      await renderApp();
      await userEvent.click(view(name));
      expect(screen.getByRole("main", { name })).toBeTruthy();
      expect(view(name).getAttribute("aria-current")).toBe("page");
      expect(screen.queryByRole("region", { name: "Chats" })).toBeNull();
      expect(screen.queryByRole("tab", { name: "Chat" })).toBeNull();
      await userEvent.click(view("Chats"));
      expect(screen.queryByRole("main", { name })).toBeNull();
      expect(shownTab()).toBe("Chat");
    },
  );

  it("keeps a view as it was left", async () => {
    await renderApp();
    await userEvent.click(view("Memory"));
    const memory = screen.getByRole("main", { name: "Memory" });
    await userEvent.click(view("Usage"));
    expect(memory.hidden).toBe(true);
    await userEvent.click(view("Memory"));
    expect(screen.getByRole("main", { name: "Memory" })).toBe(memory);
  });

  it("starts a chat from an issue of the Issues view, and opens it", async () => {
    current = live([]);
    const login: ListedIssue = {
      key: "12",
      title: "Login fails",
      body: "",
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
    };
    window.openfleet.issues = {
      state: async () => ({
        sources: [],
        issues: [login],
        links: [],
        problems: { github: null, linear: null },
        columns: [],
        moves: [],
      }),
      onChange: () => () => {},
      link: async () => null,
    } as unknown as typeof window.openfleet.issues;
    window.openfleet.agentd.call = vi.fn(async (method: string) =>
      method === "POST" ? { chat: { id: "fix-login-3f2a" } } : {},
    ) as unknown as typeof window.openfleet.agentd.call;
    await renderApp();
    await userEvent.click(view("Issues"));
    await userEvent.click(await screen.findByRole("button", { name: "Start chat" }));
    await waitFor(() => expect(view("Chats").getAttribute("aria-current")).toBe("page"));
    expect(shownTab()).toBe("Chat");
  });

  it("goes from a commit of a worker's result to Source control's graph, with it open", async () => {
    current = live([agent("lead-1a2b", { role: "lead" })]);
    const data = { status: "done", commits: [{ hash: "abcdef1", subject: "fix: the token" }] };
    const reply = entry(1, "reply", { text: JSON.stringify(data), answer: { data, said: "" } });
    window.openfleet.agentd.call = vi.fn(async (_method: string, path: string) =>
      path.endsWith("/chats")
        ? { chats: [{ id: "lead-1a2b", title: "Fix the login", state: "done", workflow: "default", agents: 1 }] }
        : path.endsWith("/record")
          ? { entries: [reply], more: false }
          : { checklists: [], chats: [] },
    ) as unknown as typeof window.openfleet.agentd.call;
    const read = graph();
    read.commits[3].hash = `abcdef1${"0".repeat(33)}`;
    window.openfleet.git.graph = async () => read;
    window.openfleet.git.source = async () => ({
      ...{ branch: "main", head: "0123456", upstream: null, remotes: [], ahead: 0, behind: 0 },
      ...{ changes: [], toPush: [], toPull: [], stashes: [] },
    });
    selectAgent("lead-1a2b");
    await renderApp();
    await userEvent.click(await screen.findByRole("button", { name: "What Lead did" }));
    await userEvent.click(await screen.findByRole("button", { name: "abcdef1 fix: the token" }));
    expect(await screen.findByRole("main", { name: "Source control" })).toBeTruthy();
    const commit = await screen.findByRole("button", { name: "c6 work" });
    await waitFor(() => expect(commit.getAttribute("aria-expanded")).toBe("true"));
  });

  it("forgets a commit no graph took once you leave Source control", async () => {
    await renderApp();
    await userEvent.click(view("Source control"));
    const { result } = renderHook(() => useAskedCommit());
    act(() => askCommit({ hash: "abcdef1", repo: "gone" }));
    expect(result.current).not.toBeNull();
    await userEvent.click(view("Usage"));
    expect(result.current).toBeNull();
  });

  it("opens Issues in the layout you used last", async () => {
    await renderApp();
    await userEvent.click(view("Issues"));
    await userEvent.click(await screen.findByRole("button", { name: "Board" }));
    await waitFor(() => expect(saved.at(-1)?.layout.issues).toBe("board"));
    cleanup();

    stored = saved.at(-1)!.layout;
    await renderApp();
    await userEvent.click(view("Issues"));
    const main = screen.getByRole("main", { name: "Issues" });
    expect(within(main).getByRole("button", { name: "Board" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("resizes the sidebar with the arrow keys on its splitter", async () => {
    await renderApp();
    const splitter = screen.getByRole("separator", { name: "Resize the sidebar" });
    splitter.focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowLeft}");
    const width = DEFAULT_LAYOUT.sidebar + 16;
    expect(splitter.getAttribute("aria-valuenow")).toBe(String(width));
    expect(screen.getByRole("region", { name: "Chats" }).style.width).toBe(`${width}px`);
    await waitFor(() => expect(saved.at(-1)?.layout.sidebar).toBe(width));
  });

  it("applies the saved layout, and does not save it back unchanged", async () => {
    stored = { version: 2, view: "usage", tab: "terminal", sidebar: 333 };
    await renderApp();
    await act(() => new Promise((done) => setTimeout(done, 400)));
    expect(saved).toEqual([]);
    expect(shownTab()).toBe("Terminal");
    expect(screen.getByRole("separator").getAttribute("aria-valuenow")).toBe("333");
  });

  it("opens Settings from the left bar, with its sections", async () => {
    await renderApp();
    await userEvent.click(view("Settings"));
    const settings = screen.getByRole("dialog", { name: "Settings" });
    const sections = within(settings).getByRole("navigation", { name: "Settings sections" });
    expect(
      within(sections)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([
      "General",
      "Appearance",
      "Capabilities",
      "Agents and models",
      "Automation defaults",
      "Workflows",
      "Chats",
      "Git and GitHub",
      "Notifications",
      "Keyboard",
      "Dictation",
      "Usage and limits",
      "Advanced",
    ]);
    expect(screen.getByRole("group", { name: "Appearance" })).toBeTruthy();
    for (const name of ["General", "Agents and models", "Chats", "Keyboard", "Advanced"]) {
      await userEvent.click(within(sections).getByRole("button", { name }));
      expect(within(settings).getByRole("group", { name })).toBeTruthy();
    }
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens Settings with ⌘, (Ctrl+, here), and from the app menu", async () => {
    let fromMenu = () => {};
    window.openfleet.folder.onSettings = (callback) => {
      fromMenu = callback;
      return () => {};
    };
    await renderApp();
    await userEvent.keyboard("{Control>},{/Control}");
    expect(screen.getByRole("group", { name: "Appearance" })).toBeTruthy();
    // Again over Settings: it stays as it is.
    await userEvent.click(screen.getByRole("button", { name: "Keyboard" }));
    await userEvent.keyboard("{Control>},{/Control}");
    expect(screen.getByRole("group", { name: "Keyboard" })).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => fromMenu());
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    // Not over another dialog, from the menu either.
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Control>}k{/Control}");
    act(() => fromMenu());
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Command palette" })).toBeTruthy();
  });

  it("goes from Settings' Workflows to the Workflows view", async () => {
    await renderApp();
    await userEvent.click(view("Settings"));
    const settings = screen.getByRole("dialog", { name: "Settings" });
    await userEvent.click(within(settings).getByRole("button", { name: "Workflows" }));
    expect(within(settings).getByText("Who works on a chat, and in what order")).toBeTruthy();
    await userEvent.click(within(settings).getByRole("button", { name: "Open Workflows" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(view("Workflows").getAttribute("aria-current")).toBe("page");
  });

  it("goes from Settings' Skills to Workflows' Skills and tools", async () => {
    current = live([]);
    await renderApp();
    await userEvent.click(view("Settings"));
    const settings = screen.getByRole("dialog", { name: "Settings" });
    await userEvent.click(within(settings).getByRole("button", { name: "Agents and models" }));
    await userEvent.click(within(settings).getByRole("button", { name: "Open Skills and tools" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(view("Workflows").getAttribute("aria-current")).toBe("page");
    const workflows = screen.getByRole("main", { name: "Workflows" });
    expect(within(workflows).getByRole("region", { name: "Skills and tools" })).toBeTruthy();
  });
});

describe("the top bar", () => {
  it("shows no branch in a folder without Git", async () => {
    window.openfleet.git.head = async () => null;
    await renderApp();
    expect(screen.queryByTestId("branch")).toBeNull();
  });

  it("shows the branch and the commits to push, read again when the window is in front", async () => {
    let head = { branch: "main", toPush: 2 as number | null, remote: true };
    window.openfleet.git.head = async () => head;
    await renderApp();
    expect((await screen.findByTestId("branch")).textContent).toBe("main");
    expect(screen.getByTestId("to-push").textContent).toBe("↑2 to push");
    head = { branch: "fix/login", toPush: 0, remote: true };
    fireEvent.focus(window);
    await waitFor(() => expect(screen.getByTestId("branch").textContent).toBe("fix/login"));
    expect(screen.queryByTestId("to-push")).toBeNull();
  });

  const asked = () =>
    live([agent("lead-1a2b")], {
      decisions: [
        { id: 7, agent_id: "lead-1a2b", question: "Which store?", options: [] },
        { id: 8, agent_id: "lead-1a2b", question: "The plan", kind: "plan" },
      ],
    });

  it("opens the Inbox, with how many wait, and closes it with Escape or a click outside", async () => {
    await renderApp();
    expect(view("Inbox")).toBeTruthy();
    cleanup();

    current = asked();
    await renderApp();
    const button = await screen.findByRole("button", { name: "Inbox 2" });
    await userEvent.click(button);
    expect(screen.getByRole("dialog", { name: "Inbox" }).textContent).toContain("Which store?");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button);
    await userEvent.click(button);
    await userEvent.click(screen.getByRole("heading", { level: 1 }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps an answer half written while the Inbox is closed", async () => {
    current = asked();
    await renderApp();
    const button = await screen.findByRole("button", { name: "Inbox 2" });
    await userEvent.click(button);
    await userEvent.click(await screen.findByRole("button", { name: "Answer" }));
    await userEvent.type(await screen.findByRole("textbox", { name: "Answer" }), "SQLite");
    await userEvent.click(button);
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(button);
    const answer = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Answer" });
    expect(answer.value).toBe("SQLite");
  });

  it("goes from a plan in the Inbox to its tab, from any view", async () => {
    current = asked();
    await renderApp();
    await userEvent.click(view("Usage"));
    await userEvent.click(await screen.findByRole("button", { name: "Inbox 2" }));
    await userEvent.click(await screen.findByRole("button", { name: "Open plan" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(shownTab()).toBe("Plan");
  });
});

describe("the left bar", () => {
  const count = (name: string) =>
    view(name).querySelector<HTMLElement>("[data-count]")?.dataset.count;

  it("counts the chats that wait on you, each once", async () => {
    const question = { question: "Which?", options: [], recommendation: null };
    current = live(
      [
        agent("lead-1a2b"),
        agent("web-3c4d", { parent_id: "lead-1a2b" }),
        agent("lead-5e6f"),
        agent("lead-7a8b"),
      ],
      {
        decisions: [
          { id: 1, agent_id: "lead-1a2b", ...question },
          { id: 2, agent_id: "web-3c4d", ...question },
          { id: 3, agent_id: "lead-5e6f", ...question },
        ],
      },
    );
    await renderApp();
    await waitFor(() => expect(count("Chats")).toBe("2"));
    expect(view("Chats").getAttribute("aria-description")).toBe("2 chats wait on you");
    expect(count("Issues")).toBeUndefined();
  });

  it("has no count while none does", async () => {
    current = live([agent("lead-1a2b")]);
    await renderApp();
    await screen.findByTestId("programs");
    expect(count("Chats")).toBeUndefined();
    expect(view("Chats").hasAttribute("aria-description")).toBe(false);
  });
});

describe("the status bar", () => {
  it("shows the service and its version", async () => {
    await renderApp();
    const state = await screen.findByTestId("service-state");
    expect(state.getAttribute("data-state")).toBe("running");
    expect(screen.getByTestId("service-version").textContent).toBe("0.1.0");
    expect(state.textContent).toBe("Service running");
    expect(state.parentElement?.title).toBe("http://127.0.0.1:8790, started by this app");
    expect(screen.queryByTestId("agents-working")).toBeNull();
  });

  it("counts the folder's agents at work", async () => {
    current = live([
      agent("lead-1a2b", { status: "running" }),
      agent("web-3c4d", { status: "running" }),
      agent("api-5e6f"),
    ]);
    await renderApp();
    expect((await screen.findByTestId("agents-working")).textContent).toBe("2 agents working");
  });

  it("names the programs that are ready, while the service runs", async () => {
    const program = { models: [], efforts: [] };
    current = live([], {
      providers: [
        { ...program, name: "claude", label: "Claude Code", usable: true },
        { ...program, name: "codex", label: "Codex", usable: false },
        { ...program, name: "opencode", label: "OpenCode" },
      ],
    });
    await renderApp();
    expect((await screen.findByTestId("programs")).textContent).toBe("Claude Code, OpenCode ready");
    cleanup();
    window.openfleet.service.status = async () => ({ ...RUNNING, state: "restarting" });
    await renderApp();
    await screen.findByText("Service restarting");
    expect(screen.queryByTestId("programs")).toBeNull();
  });

  it("says when the host's rate limit delays the pull requests, and only then", async () => {
    let push: (status: SyncStatus) => void = () => {};
    window.openfleet.git.onSyncStatus = (callback) => {
      push = callback;
      return () => {};
    };
    await renderApp();
    await screen.findByTestId("service-state");
    expect(screen.queryByTestId("sync-delayed")).toBeNull();
    act(() => push({ delayed: true, until: null }));
    expect(screen.getByTestId("sync-delayed").textContent).toBe(
      "Pull request sync delayed by the host's rate limit",
    );
    act(() => push({ delayed: true, until: Date.UTC(2026, 11, 22, 14, 5) }));
    expect(screen.getByTestId("sync-delayed").textContent).toMatch(/^Pull request sync delayed until .*05.* by the host's rate limit$/);
    act(() => push({ delayed: false, until: null }));
    expect(screen.queryByTestId("sync-delayed")).toBeNull();
  });

  it("shows no update notice until a check finds a newer release", async () => {
    await renderApp();
    await screen.findByTestId("service-state");
    expect(screen.queryByTestId("release-notice")).toBeNull();
    for (const status of [
      { state: "error", error: "could not reach GitHub: offline" },
      { state: "current", installed: "0.2.0", latest: "0.2.0", url: RELEASES },
    ] as ReleaseStatus[]) {
      act(() => releaseListener?.(status));
      expect(screen.queryByTestId("release-notice")).toBeNull();
    }
  });

  it("links a newer release to its page, opened outside the app", async () => {
    const url = `${RELEASES}/tag/v0.3.0`;
    release = { state: "newer", installed: "0.2.0", latest: "0.3.0", url };
    await renderApp();
    const notice = await screen.findByTestId("release-notice");
    expect(notice.textContent).toBe("cuadrilla 0.3.0 is out");
    expect(notice.getAttribute("href")).toBe(url);
    await userEvent.setup().click(notice);
    expect(window.openfleet.release.open).toHaveBeenCalledWith(url);
  });
});

describe("the tabs that apply", () => {
  it("shows no preview UI for a repo without a launch config", async () => {
    current = live([agent("web-1a2b", { cwd: "~/src/my-app/.worktrees/web-1a2b" })]);
    // A saved layout with the preview in front still hides it.
    stored = { ...DEFAULT_LAYOUT, tab: "preview" };
    await renderApp();
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(tabs()).not.toContain("Preview");
    expect(shownTab()).toBe("Chat");
    expect(screen.queryByTestId("preview-viewport")).toBeNull();
    expect(screen.queryByRole("button", { name: "New preview tab" })).toBeNull();
    expect(preview.placed).toBeNull();
  });

  it("shows the Preview tab, in its place, for a chat whose worktree has a launch config", async () => {
    current = live([
      agent("api-3c4d", { cwd: "~/src/my-app/.worktrees/api-3c4d" }),
      agent("web-1a2b", { cwd: "~/src/my-app/.worktrees/web-1a2b", launch_config: true }),
    ]);
    selectAgent("web-1a2b");
    await renderApp();
    await screen.findByRole("tab", { name: "Preview" });
    expect(tabs()).toEqual(["Chat", "Changes", "Terminal", "Preview", "Pull request"]);
    act(() => selectAgent("api-3c4d"));
    expect(tabs()).toEqual(["Chat", "Changes", "Terminal", "Pull request"]);
  });

  it("shows the Preview tab while a server runs for the chat, and only for it", async () => {
    const server = {
      chat: "web-1a2b",
      project: "my-app",
      port: 20000,
      url: "http://localhost:20000",
      name: "node",
      pid: 7,
      started_by: "user",
      since: null,
    };
    current = live([agent("web-1a2b"), agent("api-3c4d")], { servers: [server] });
    selectAgent("web-1a2b");
    await renderApp();
    expect(await screen.findByRole("tab", { name: "Preview" })).toBeTruthy();
    act(() => selectAgent("api-3c4d"));
    expect(tabs()).not.toContain("Preview");
  });

  it("keeps the Preview tab while a preview tab of the chat is open, as one an agent opened", async () => {
    current = live([
      agent("web-1a2b", { cwd: "~/src/my-app/.worktrees/web-1a2b" }),
      agent("api-3c4d", { cwd: "~/src/my-app/.worktrees/api-3c4d" }),
    ]);
    await preview.api.open("~/src/my-app/.worktrees/web-1a2b", "http://localhost:3000");
    selectAgent("web-1a2b");
    await renderApp();
    expect(await screen.findByRole("tab", { name: "Preview" })).toBeTruthy();
    act(() => selectAgent("api-3c4d"));
    expect(tabs()).not.toContain("Preview");
  });

  it("takes the preview off the window while the Inbox is over it, and in another view", async () => {
    current = live([agent("web-1a2b", { launch_config: true })]);
    selectAgent("web-1a2b");
    await preview.api.open("/work/my-app/.orch/worktrees/web-1a2b", "http://localhost:3000");
    stored = { ...DEFAULT_LAYOUT, tab: "preview" };
    await renderApp();
    await waitFor(() => expect(preview.placed).not.toBeNull());
    await userEvent.click(view("Inbox"));
    await waitFor(() => expect(preview.placed).toBeNull());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(preview.placed).not.toBeNull());
    await userEvent.click(view("Usage"));
    await waitFor(() => expect(preview.placed).toBeNull());
  });

  it("shows the Team tab, with how many, for a chat of more than one agent", async () => {
    current = live([
      agent("lead-4d4d", { role: "lead" }),
      agent("core-3f2a", { parent_id: "lead-4d4d" }),
      agent("alone-9c9c", { role: "lead" }),
    ]);
    selectAgent("alone-9c9c");
    stored = { ...DEFAULT_LAYOUT, tab: "team" };
    await renderApp();
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(tabs()).toEqual(["Chat", "Changes", "Terminal", "Pull request"]);
    expect(shownTab()).toBe("Chat");
    act(() => selectAgent("core-3f2a"));
    expect(tabs()).toEqual(["Chat", "Team 2", "Changes", "Terminal", "Pull request"]);
    // The saved tab comes back with what it shows.
    expect(shownTab()).toBe("Team");
  });

  describe("on a small window", () => {
    beforeEach(() => windowOf(1280));
    const list = () => screen.queryByRole("region", { name: "Chats" });
    const strip = () => screen.getByRole("navigation", { name: "Chats, folded" });

    beforeEach(() => {
      const chat = { id: "lead-4d4d", title: "Fix the login", state: "in_review", workflow: null, branch: null };
      const other = { ...chat, id: "alone-9c9c", title: "Dark mode", state: "working" };
      const call = window.openfleet.agentd.call;
      window.openfleet.agentd.call = (async (method: Parameters<typeof call>[0], path: string) =>
        path === "/api/projects/my-app/chats" ? { chats: [chat, other] } : call(method, path)) as typeof call;
      current = live([agent("lead-4d4d", { role: "lead" }), agent("alone-9c9c", { role: "lead" }), agent("core-3f2a", { parent_id: "alone-9c9c" })]);
      selectAgent("lead-4d4d");
    });

    it("folds the chats to a dot each, in the list's order, that opens its chat", async () => {
      await renderApp();
      expect(list()).toBeNull();
      const dots = await within(strip()).findAllByRole("button", { name: /, / });
      expect(dots.map((dot) => dot.getAttribute("aria-label"))).toEqual([
        "Dark mode, Working",
        "Fix the login, In review",
      ]);
      expect(dots[1].getAttribute("aria-current")).toBe("page");
      await userEvent.click(dots[0]);
      expect(await screen.findByRole("heading", { name: "Dark mode" })).toBeTruthy();
      await userEvent.click(within(strip()).getByRole("button", { name: "New chat" }));
      expect(screen.getByRole("main", { name: "New chat" })).toBeTruthy();
    });

    it("opens the list over the content until you pick a chat or leave it", async () => {
      await renderApp();
      const open = () => userEvent.click(within(strip()).getByRole("button", { name: "Show the chats" }));
      await open();
      expect(document.activeElement).toBe(list());
      await userEvent.keyboard("{Escape}");
      expect(list()).toBeNull();
      await open();
      await userEvent.click(screen.getByRole("tabpanel"));
      expect(list()).toBeNull();
      await open();
      await userEvent.click(within(list()!).getByRole("button", { name: /^Dark mode/ }));
      expect(list()).toBeNull();
      expect(await screen.findByRole("heading", { name: "Dark mode" })).toBeTruthy();
      // Another pane over the content takes its place.
      act(() => selectAgent("core-3f2a"));
      await open();
      await userEvent.click(await screen.findByRole("button", { name: "Progress" }));
      expect(list()).toBeNull();
      expect(screen.getByRole("complementary", { name: "Progress" })).toBeTruthy();
      // An open list goes back beside the content with the room for it.
      act(() => windowOf(1440));
      expect(list()).toBeTruthy();
      expect(screen.queryByRole("navigation", { name: "Chats, folded" })).toBeNull();
    });
  });

  it("has no Pull request and no graph in a folder without Git", async () => {
    current = live([]);
    Object.assign((current as LiveState).projects[0], { base_branch: "", git: false });
    window.openfleet.git.head = async () => null;
    await renderApp();
    await waitFor(() => expect(tabs()).toEqual(["Chat", "Changes", "Terminal"]));
    await userEvent.click(view("Source control"));
    expect(screen.getByText(/once this folder has Git/)).toBeTruthy();
    // One screen that offers to initialize it, not an error.
    await userEvent.click(screen.getByRole("button", { name: "Initialize Git" }));
    expect(window.openfleet.agentd.call).toHaveBeenCalledWith(
      "POST",
      "/api/projects/my-app/init-git",
    );
  });

  it("says over a chat what its agents work on without Git, and applies it once you agree", async () => {
    const worker = agent("lead-0000", { role: "lead", branch: "", cwd: "/copies/lead-0000" });
    current = live([worker]);
    Object.assign((current as LiveState).projects[0], { base_branch: "", git: false });
    window.openfleet.git.head = async () => null;
    const file = { path: "a.py", status: "M", added: 1, removed: 0 };
    const applied: unknown[] = [];
    window.openfleet.agentd.call = vi.fn(async (_method, path, body) => {
      if (path.endsWith("/code/changes")) return { files: [file] };
      if (!path.endsWith("/apply")) return {};
      applied.push(body);
      return applied.length === 1 ? { confirm: "a.py changed in the folder too. Overwrite it?" } : {};
    });
    selectAgent("lead-0000");
    await renderApp();
    expect(await screen.findByText("not a Git repository")).toBeTruthy();
    const banner = await screen.findByRole("region", { name: "Folder without Git" });
    const apply = within(banner).getByRole("button", { name: "Apply to folder" });
    await waitFor(() => expect(apply).toHaveProperty("disabled", false));

    await userEvent.click(apply);
    expect((await within(banner).findByRole("alert")).textContent).toMatch(/Overwrite it\?$/);
    await userEvent.click(within(banner).getByRole("button", { name: "Overwrite" }));
    await waitFor(() => expect(applied).toEqual([{ confirm: false }, { confirm: true }]));
    expect(within(banner).queryByRole("alert")).toBeNull();

    // It is the conversation's: another tab has its own.
    await userEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    expect(screen.queryByRole("region", { name: "Folder without Git" })).toBeNull();
  });

  it("offers Initialize Git for a repository made in the folder outside the app", async () => {
    current = live([]);
    Object.assign((current as LiveState).projects[0], {
      base_branch: "",
      git: false,
      repos: [{ name: "my-app", path: "~/src/my-app", branch: "main" }],
    });
    await renderApp();
    await userEvent.click(view("Source control"));
    // The service then takes the repository over as it is.
    expect(await screen.findByRole("button", { name: "Initialize Git" })).toBeTruthy();
  });

  it("says so when the folder can't be read, and never that it has no Git", async () => {
    current = live([]);
    Object.assign((current as LiveState).projects[0], {
      base_branch: "",
      git: false,
      repos: [],
      refused: true,
    });
    window.openfleet.git.head = async () => null;
    const openPrivacy = vi.fn(async () => {});
    window.openfleet.folder.openPrivacy = openPrivacy;
    await renderApp();
    await userEvent.click(view("Source control"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/can't read this folder/);
    expect(screen.queryByRole("button", { name: "Initialize Git" })).toBeNull();
    expect(screen.queryByText("not a Git repository")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Open Privacy & Security" }));
    expect(openPrivacy).toHaveBeenCalledOnce();
  });

  it("shows Source control, not Initialize Git, in a folder that holds repositories", async () => {
    window.openfleet.git.head = async () => ({ branch: null, toPush: null, remote: true });
    const across = (changed: boolean) => {
      const repo = { name: "frontend", branch: "orch/lead-0000", base: "main", added: 1, removed: 0 };
      const next = live([agent("lead-0000", { branch: "", repos: [{ ...repo, changed }] })]);
      Object.assign(next.projects[0], {
        base_branch: "",
        git: false,
        repos: [{ name: "frontend", path: "~/src/my-app/frontend", branch: "main" }],
      });
      return next;
    };
    current = across(false);
    const listeners = new Set<(state: unknown) => void>();
    window.openfleet.agentd.onState = (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    };
    selectAgent("lead-0000");
    await renderApp();
    // No pull request before the chat changed one.
    await waitFor(() => expect(tabs()).toEqual(["Chat", "Changes", "Terminal"]));
    expect(screen.queryByTestId("branch")).toBeNull();
    act(() => listeners.forEach((listener) => listener(across(true))));
    await waitFor(() => expect(tabs()).toEqual(["Chat", "Changes", "Terminal", "Pull request"]));
    await userEvent.click(view("Source control"));
    expect(screen.queryByText(/once this folder has Git/)).toBeNull();
  });

  it("has no Pull request in a repository without a remote, until it gets one or you add it", async () => {
    let head = { branch: "main", toPush: null, remote: false };
    window.openfleet.git.head = async () => head;
    current = live([agent("lead-0000")]);
    selectAgent("lead-0000");
    await renderApp();
    expect((await screen.findByTestId("branch")).textContent).toBe("main");
    expect(tabs()).toEqual(["Chat", "Changes", "Terminal"]);

    head = { ...head, remote: true };
    fireEvent.focus(window);
    expect(await screen.findByRole("tab", { name: "Pull request" })).toBeTruthy();

    head = { ...head, remote: false };
    fireEvent.focus(window);
    await waitFor(() => expect(tabs()).toEqual(["Chat", "Changes", "Terminal"]));
    await userEvent.click(screen.getByRole("button", { name: "Add a tab" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Pull request" }));
    expect(tabs()).toEqual(["Chat", "Changes", "Terminal", "Pull request"]);
    expect(shownTab()).toBe("Pull request");
  });

  it("shows the Plan tab when the chat's workflow plans, or a plan of it waits", async () => {
    current = live(
      [agent("lead-1a2b"), agent("lead-5e6f"), agent("w-5e6f", { parent_id: "lead-5e6f" })],
      { decisions: [{ id: 8, agent_id: "w-5e6f", question: "The plan", kind: "plan" }] },
    );
    // The chat list's rows say whose workflow plans.
    const chats = [
      { id: "lead-1a2b", title: "Fix login", state: "working", workflow: "default", plans: true },
      { id: "lead-5e6f", title: "Search", state: "waiting", workflow: "solo", plans: false },
    ];
    vi.mocked(window.openfleet.agentd.call).mockImplementation(async (_method, path) =>
      path === "/api/projects/my-app/chats" ? { chats } : {},
    );
    selectAgent("lead-1a2b");
    await renderApp();
    expect(await screen.findByRole("tab", { name: "Plan" })).toBeTruthy();
    act(() => selectAgent("lead-5e6f"));
    expect(tabs()).toContain("Plan");

    cleanup();
    current = live([agent("lead-0000")]);
    selectAgent("lead-0000");
    await renderApp();
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(tabs()).not.toContain("Plan");
  });

  it("shows the Diagram tab once the chat's lead drew one, and never offers it by hand", async () => {
    current = live([agent("lead-1a2b"), agent("lead-5e6f")]);
    const chats = [
      { id: "lead-1a2b", title: "Fix login", state: "working", workflow: "solo", diagrams: "2026-01-01T10:00:00+00:00" },
      { id: "lead-5e6f", title: "Search", state: "working", workflow: "solo", diagrams: null },
    ];
    vi.mocked(window.openfleet.agentd.call).mockImplementation(async (_method, path) =>
      path === "/api/projects/my-app/chats" ? { chats } : {},
    );
    selectAgent("lead-1a2b");
    await renderApp();
    expect(await screen.findByRole("tab", { name: "Diagram" })).toBeTruthy();
    act(() => selectAgent("lead-5e6f"));
    expect(tabs()).not.toContain("Diagram");
    await userEvent.click(screen.getByRole("button", { name: "Add a tab" }));
    expect(screen.getByRole("menuitem", { name: "Preview" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Diagram" })).toBeNull();
  });

  it("has Map among its views once the project has one", async () => {
    const views = () => within(screen.getByRole("navigation", { name: "Views" }));
    current = live([agent("lead-1a2b")]);
    await renderApp();
    expect(views().queryByRole("button", { name: "Map" })).toBeNull();

    cleanup();
    const state = live([agent("lead-1a2b")]);
    current = { ...state, projects: [{ ...state.projects[0], map: "2026-01-01T10:00:00+00:00" }] };
    await renderApp();
    await userEvent.click(await screen.findByRole("button", { name: "Map" }));
    expect(screen.getByRole("heading", { name: "Map", level: 2 })).toBeTruthy();
  });

  it("opens the Preview to test a chat that has none yet", async () => {
    stored = { ...DEFAULT_LAYOUT, guide: "done" };
    current = live([agent("lead-1a2b", { role: "lead" })]);
    const chats = [{ id: "lead-1a2b", title: "Fix login", state: "in_review", workflow: "solo" }];
    const outcome = { state: "in_review", ended: "done", said: "Done.", repos: [], checks: null, tests: null, next: "test" };
    vi.mocked(window.openfleet.agentd.call).mockImplementation(async (_method, path) =>
      path === "/api/projects/my-app/chats" ? { chats }
      : path.endsWith("/outcome") ? outcome
      : path.endsWith("/record") ? { entries: [], more: false }
      : { checklists: [] },
    );
    selectAgent("lead-1a2b");
    await renderApp();
    expect(tabs()).not.toContain("Preview");
    await userEvent.click(await screen.findByRole("button", { name: "Test it in the Preview" }));
    expect(shownTab()).toBe("Preview");
  });

  it("opens the Preview of a finished chat from the Inbox, over a chat that shows its own", async () => {
    stored = { ...DEFAULT_LAYOUT, guide: "done" };
    current = live([agent("lead-1a2b", { role: "lead" }), agent("lead-5e6f", { role: "lead", launch_config: true })]);
    const chats = [
      { id: "lead-1a2b", title: "Fix login", state: "in_review", workflow: "solo" },
      { id: "lead-5e6f", title: "Search", state: "working", workflow: "solo" },
    ];
    const outcome = { state: "in_review", ended: "done", said: "Done.", repos: [], next: "test" };
    vi.mocked(window.openfleet.agentd.call).mockImplementation(async (_method, path) =>
      path === "/api/projects/my-app/chats" ? { chats }
      : path.endsWith("/outcome") ? outcome
      : path.endsWith("/record") ? { entries: [], more: false }
      : { checklists: [] },
    );
    selectAgent("lead-5e6f");
    await renderApp();
    await waitFor(() => expect(tabs()).toContain("Preview"));
    await userEvent.click(await screen.findByRole("button", { name: "Inbox 1" }));
    const inbox = screen.getByRole("dialog", { name: "Inbox" });
    await userEvent.click(await within(inbox).findByRole("button", { name: "Test it" }));
    expect(selectedAgent()).toBe("lead-1a2b");
    expect(shownTab()).toBe("Preview");
    expect(screen.queryByRole("dialog", { name: "Inbox" })).toBeNull();
  });

  it("guides you over the folder's first chat, once", async () => {
    current = live([agent("lead-1a2b", { role: "lead" })]);
    const chats = [{ id: "lead-1a2b", title: "Fix login", state: "working", workflow: "solo" }];
    vi.mocked(window.openfleet.agentd.call).mockImplementation(async (_method, path) =>
      path === "/api/projects/my-app/chats" ? { chats } : {},
    );
    selectAgent("lead-1a2b");
    await renderApp();
    const guide = await screen.findByRole("dialog", { name: "This is a chat" });
    await userEvent.click(within(guide).getByRole("button", { name: /^Next/ }));
    await waitFor(() => expect(saved.at(-1)?.layout.guide).toBe(1));

    // Opened again, with another chat by now, it goes on where it was.
    cleanup();
    stored = saved.at(-1)?.layout;
    chats.push({ ...chats[0], id: "lead-5e6f", title: "Search" });
    await renderApp();
    await userEvent.click(await screen.findByRole("button", { name: "Skip the guide" }));
    await waitFor(() => expect(saved.at(-1)?.layout.guide).toBe("done"));

    cleanup();
    stored = saved.at(-1)?.layout;
    chats.pop();
    await renderApp();
    await screen.findByRole("heading", { name: "Fix login" });
    expect(screen.queryByRole("button", { name: "Skip the guide" })).toBeNull();
  });

  it("adds a tab that doesn't show with +, and keeps it", async () => {
    current = live([agent("lead-0000")]);
    selectAgent("lead-0000");
    await renderApp();
    await userEvent.click(screen.getByRole("button", { name: "Add a tab" }));
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(items).toEqual(["Team", "Preview", "Plan"]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Preview" }));
    expect(tabs()).toEqual(["Chat", "Changes", "Terminal", "Preview", "Pull request"]);
    expect(shownTab()).toBe("Preview");
    await waitFor(() =>
      expect(saved.at(-1)?.layout).toEqual({ ...DEFAULT_LAYOUT, tab: "preview", added: ["preview"] }),
    );

    // It stays in another chat, and in the window opened again.
    cleanup();
    stored = saved.at(-1)?.layout;
    await renderApp();
    expect(tabs()).toEqual(["Chat", "Changes", "Terminal", "Preview", "Pull request"]);
  });
});
