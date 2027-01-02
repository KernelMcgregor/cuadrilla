// @vitest-environment jsdom
// The command palette in the window: opened, worked with the keyboard alone, and what it opens,
// in its place or beside.

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/renderer/App";
import { closeNewChat } from "../src/renderer/chats/newChatStore";
import { DEFAULT_LAYOUT } from "../src/renderer/layout/model";
import { FileView } from "../src/renderer/palette/FileView";
import { selectAgent } from "../src/renderer/session/selection";
import "./fixtures/resize";
import { fakeDiagram } from "./fixtures/diagram";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";
import { fakeTerminal } from "./fixtures/terminal";

const CHATS = [
  { id: "lead-1a2b", title: "Number roll for scores", state: "working", workflow: "default" },
  { id: "lead-3c4d", title: "Fix the login", state: "done", workflow: "default" },
];
const WORKFLOWS = ["default", "debug"].map((name) => ({
  name,
  description: `The ${name} workflow`,
  origin: "built-in",
  file: `${name}.yaml`,
  text: `name: ${name}\n`,
  data: { name, description: "", roles: { lead: {} } },
}));
const MEMORY = {
  scope: "project",
  id: "rolling-releases",
  file: "decisions.md",
  title: "Rolling releases",
  type: "decision",
  body: "Release from main.",
  source: "release from main",
  origin: "owner",
  created: "2026-12-14",
  last_validated: "2026-12-14",
  expires: null,
  paths: null,
  status: "active",
  superseded_by: null,
  active: true,
  flags: [],
};

let answers: Record<string, unknown>;
let call: ReturnType<typeof vi.fn>;
let fromMenu: () => void;

beforeEach(() => {
  answers = {
    "/api/projects/my-app/chats": { chats: CHATS },
    "/api/workflows": { workflows: WORKFLOWS, problems: [], targets: ["user", "repo"] },
    "/api/workflows/schema": { type: "object", properties: {} },
    "/api/memory": { entries: [MEMORY] },
  };
  call = vi.fn(async (_method: string, path: string) => {
    const answer = answers[path.split("?")[0]];
    if (answer instanceof Error) throw answer;
    return answer ?? { entries: [], more: false, agents: [] };
  });
  window.openfleet = {
    dictation: fakeDictation().api,
    diagram: fakeDiagram(),
    issues: noIssues(),
    folder: {
      ...fakeFolder(),
      files: async () => ({
        paths: ["src/NumberRoll.ts", "src/NumberRoll.test.ts", "README.md"],
        truncated: false,
      }),
      onPalette: (callback) => {
        fromMenu = callback;
        return () => {};
      },
    },
    service: {
      status: async () => ({
        state: "running",
        port: 8790,
        version: "0.1.0",
        owned: true,
        pid: 42,
        error: null,
      }),
      onStatus: () => () => {},
    },
    release: noRelease(),
    forge: noForge(),
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => DEFAULT_LAYOUT, save: async () => {} },
    agentd: {
      watchEvents: () => () => {},
      watchChat: () => () => {},
      call: call as unknown as typeof window.openfleet.agentd.call,
      current: async () => live([agent("lead-1a2b"), agent("lead-3c4d")]),
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: { ...noGit(), head: async () => ({ branch: "main", toPush: null, remote: true }) },
    preview: fakePreview().api,
  };
});

afterEach(() => {
  cleanup();
  closeNewChat();
  vi.restoreAllMocks();
});

const dialog = () => screen.queryByRole("dialog", { name: "Command palette" });
const box = () => screen.getByRole("combobox", { name: /^Search chats/ });
const options = () =>
  within(dialog()!)
    .queryAllByRole("option")
    .map((option) => option.textContent);
/** The option the keyboard is on, as a screen reader hears it. */
const active = () => {
  const id = box().getAttribute("aria-activedescendant");
  const option = id === null ? null : document.getElementById(id);
  expect(option?.getAttribute("aria-selected")).toBe("true");
  return option?.textContent;
};
const shownTab = () => screen.getByRole("tabpanel").getAttribute("aria-label");

/** The window with the palette open and everything read. */
async function open() {
  render(<App />);
  await screen.findByTestId("shell");
  await userEvent.keyboard("{Control>}k{/Control}");
  await waitFor(() => expect(options()).toContain("Fix the logindone"));
}

describe("New chat", () => {
  it("opens with Ctrl+N from any view, and leaves when a tab is shown", async () => {
    render(<App />);
    await screen.findByTestId("shell");
    await userEvent.click(screen.getByRole("button", { name: "Usage" }));
    await userEvent.keyboard("{Control>}n{/Control}");
    expect(screen.getByRole("main", { name: "New chat" })).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "What should we work on in my-app?" }),
    ).toBeTruthy();
    await userEvent.keyboard("{Control>}k{/Control}");
    await userEvent.type(box(), ">terminal{Enter}");
    expect(screen.queryByRole("main", { name: "New chat" })).toBeNull();
    expect(shownTab()).toBe("Terminal");
  });
});

describe("opening the palette", () => {
  it("opens with Ctrl+K and closes with it or Escape, giving the focus back", async () => {
    render(<App />);
    await screen.findByTestId("shell");
    const usage = screen.getByRole("button", { name: "Usage" });
    usage.focus();
    for (const close of ["{Escape}", "{Control>}k{/Control}"]) {
      await userEvent.keyboard("{Control>}k{/Control}");
      expect(document.activeElement).toBe(box());
      await userEvent.keyboard(close);
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(usage);
    }
  });

  it("opens with ⌘K on a Mac, where Ctrl+K stays the text fields' own", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    render(<App />);
    await screen.findByTestId("shell");
    await userEvent.keyboard("{Control>}k{/Control}");
    expect(dialog()).toBeNull();
    await userEvent.keyboard("{Meta>}k{/Meta}");
    expect(dialog()).not.toBeNull();
  });

  it("opens from the top bar, and opens and closes from the menu", async () => {
    render(<App />);
    await screen.findByTestId("shell");
    await userEvent.click(screen.getByRole("button", { name: /^Search chats/ }));
    expect(dialog()).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    act(() => fromMenu());
    expect(dialog()).not.toBeNull();
    act(() => fromMenu());
    expect(dialog()).toBeNull();
  });

  it("stays closed over another dialog", async () => {
    render(<App />);
    await screen.findByTestId("shell");
    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    await userEvent.keyboard("{Control>}k{/Control}");
    act(() => fromMenu());
    expect(dialog()).toBeNull();
  });
});

describe("the keyboard in the palette", () => {
  it("moves through every group with the arrows, round the ends", async () => {
    await open();
    await userEvent.type(box(), "roll");
    expect(options()).toEqual([
      "Number roll for scoresworking",
      "src/NumberRoll.ts",
      "src/NumberRoll.test.ts",
      "Rolling releasesdecision",
    ]);
    expect(active()).toBe("Number roll for scoresworking");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(active()).toBe("src/NumberRoll.test.ts");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(active()).toBe("Number roll for scoresworking");
    await userEvent.keyboard("{ArrowUp}");
    expect(active()).toBe("Rolling releasesdecision");
    // Typing starts again from the first.
    await userEvent.type(box(), "ing");
    expect(active()).toBe("Rolling releasesdecision");
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(box());
  });

  it("does nothing on Enter when nothing is found", async () => {
    await open();
    await userEvent.type(box(), "nowhere{ArrowDown}{Enter}");
    expect(
      screen.getByText("Nothing found. Try fewer letters, or type > to see every command."),
    ).toBeTruthy();
    expect(dialog()).not.toBeNull();
  });

  it("says open beside only for what can", async () => {
    await open();
    await userEvent.type(box(), "readme");
    expect(screen.getByText(/open beside/)).toBeTruthy();
    await userEvent.clear(box());
    await userEvent.type(box(), ">usage");
    expect(screen.queryByText(/open beside/)).toBeNull();
  });
});

describe("what a row says", () => {
  it("how far a chat is, and who changed a file of the open one", async () => {
    answers["/api/projects/my-app/chats/lead-1a2b/checklists"] = {
      checklists: [
        {
          agent_id: "lead-1a2b",
          total: 5,
          done: 2,
          steps: ["done", "done", "in_progress", "pending", "pending"].map((state, n) => ({
            text: `Step ${n}`,
            state,
          })),
        },
      ],
    };
    answers["/api/agents/lead-1a2b/code/changes"] = {
      base: "main",
      files: [{ path: "src/NumberRoll.ts", status: "M", added: 48, removed: 6 }],
    };
    answers["/api/projects/my-app/chats/lead-1a2b/record"] = {
      entries: [
        {
          id: 1,
          agent_id: "lead-1a2b",
          kind: "edit",
          edits: [{ path: "src/NumberRoll.ts", added: 48, removed: 6 }],
        },
      ],
      more: false,
    };
    window.openfleet.agentd.current = async () =>
      live([agent("lead-1a2b", { status: "running" }), agent("lead-3c4d")]);
    selectAgent("lead-1a2b");
    await open();
    const name = live([agent("lead-1a2b")]).projects[0].agents[0].name;
    await userEvent.type(box(), "number");
    await waitFor(() =>
      expect(options()).toEqual([
        "Number roll for scoresworking · 3 of 5 steps",
        `src/NumberRoll.ts${name} +48 −6`,
        "src/NumberRoll.test.ts",
      ]),
    );
  });

  it("only the state when the steps can't be read: they are extra", async () => {
    answers["/api/projects/my-app/chats/lead-1a2b/checklists"] = new Error("no such chat");
    await open();
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("GET", "/api/projects/my-app/chats/lead-1a2b/checklists"),
    );
    await userEvent.type(box(), "for scores");
    expect(options()).toEqual(["Number roll for scoresworking"]);
    expect(within(dialog()!).queryByText(/no such chat/)).toBeNull();
  });

  it("finds a memory by what it says", async () => {
    await open();
    await userEvent.type(box(), "from main");
    expect(options()).toEqual(["Rolling releasesdecision"]);
  });
});

describe("what Enter opens", () => {
  it("New chat, at its workflows", async () => {
    await open();
    await userEvent.type(box(), ">with workflow{Enter}");
    const list = await screen.findByRole("menu", { name: "Workflow" });
    await waitFor(() => expect(list.contains(document.activeElement)).toBe(true));
  });

  it("a chat, in the Chat tab", async () => {
    await open();
    await userEvent.type(box(), "login{Enter}");
    expect(dialog()).toBeNull();
    expect(shownTab()).toBe("Chat");
    expect(await screen.findByRole("heading", { name: "Fix the login" })).toBeTruthy();
  });

  it("a file, in a tab of its own until it is closed", async () => {
    await open();
    await userEvent.type(box(), "readme{Enter}");
    expect(shownTab()).toBe("README.md");
    expect(await screen.findByText("The text of README.md")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Close README.md" }));
    expect(shownTab()).toBe("Chat");
    expect(screen.queryByRole("tab", { name: "README.md" })).toBeNull();
  });

  it("a Markdown file drawn, and any other as its text", async () => {
    window.openfleet.folder.readFile = async () => "# Setup\n\nRun **this**.";
    await open();
    await userEvent.type(box(), "readme{Enter}");
    expect((await screen.findByText("this")).tagName).toBe("STRONG");
    cleanup();
    render(<FileView path="notes.txt" />);
    expect((await screen.findByLabelText("notes.txt")).textContent).toBe("# Setup\n\nRun **this**.");
  });

  it("why a file can't be shown", async () => {
    window.openfleet.folder.readFile = async () => {
      throw new Error("README.md is not a text file.");
    };
    await open();
    await userEvent.type(box(), "readme{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("README.md is not a text file.");
  });

  it("a workflow, in the Workflows view, and another one after it", async () => {
    await open();
    await userEvent.type(box(), "debug{Enter}");
    const view = screen.getByRole("main", { name: "Workflows" });
    expect(await within(view).findByRole("heading", { name: "Debug" })).toBeTruthy();
    await userEvent.keyboard("{Control>}k{/Control}");
    await waitFor(() => expect(options()).toContain("Fix the logindone"));
    await userEvent.type(box(), "the default workflow{Enter}");
    expect(await within(view).findByRole("heading", { name: "Default" })).toBeTruthy();
  });

  it("a memory, opened in the Memory view", async () => {
    await open();
    await userEvent.type(box(), "rolling{Enter}");
    const view = screen.getByRole("main", { name: "Memory" });
    expect(await within(view).findByRole("region", { name: "Rolling releases" })).toBeTruthy();
    expect(call).toHaveBeenCalledWith("GET", "/api/memory?project=my-app");
  });
});

describe("commands", () => {
  it("are all there after >, and only they", async () => {
    await open();
    await userEvent.type(box(), ">");
    expect(options()).toEqual([
      "New chat…Ctrl+N",
      "Start a chat with workflow…",
      "Go to Chats",
      "Go to Source control",
      "Go to Issues",
      "Go to Memory",
      "Go to Workflows",
      "Go to Map",
      "Go to Usage",
      "Show Chat",
      "Show Changes",
      "Show TerminalCtrl+`",
      // No chat is open: no Plan.
      "Show Pull request",
      "Settings: automation",
      "Settings: branch flow",
      "Settings: worktrees",
      "Settings: run commands",
      "Settings: general",
      "Settings: appearanceCtrl+,",
      "Settings: capabilities",
      "Settings: agents and models",
      "Settings: automation defaults",
      "Settings: workflows",
      "Settings: chats",
      "Settings: Git and GitHub",
      "Settings: notifications",
      "Settings: keyboard",
      "Settings: dictation",
      "Settings: usage and limits",
      "Settings: advanced",
      "Settings: overnight mode",
      "Settings: accent colourCtrl+,",
      "Settings: skills",
      "Settings: diagrams",
      "Settings: release branch",
    ]);
  });

  it("run with Enter, and with Ctrl+Enter too", async () => {
    await open();
    await userEvent.type(box(), ">terminal{Enter}");
    expect(shownTab()).toBe("Terminal");
    await userEvent.keyboard("{Control>}k{/Control}");
    await userEvent.type(box(), ">usage{Control>}{Enter}{/Control}");
    expect(screen.getByRole("main", { name: "Usage" })).toBeTruthy();
  });

  it("open a dialog, which gives the focus back to what had it before the palette", async () => {
    await open();
    await userEvent.keyboard("{Escape}");
    const usage = screen.getByRole("button", { name: "Usage" });
    usage.focus();
    await userEvent.keyboard("{Control>}k{/Control}");
    await userEvent.type(box(), ">skills{Enter}");
    const settings = screen.getByRole("dialog", { name: "Settings" });
    expect(within(settings).getByRole("region", { name: "Skills" })).toBeTruthy();
    expect(settings.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(usage);
    await userEvent.keyboard("{Control>}k{/Control}");
    await userEvent.type(box(), ">new chat{Enter}");
    expect(screen.getByRole("main", { name: "New chat" })).toBeTruthy();
  });
});

describe("open beside", () => {
  const beside = (name: string) => screen.queryByRole("region", { name: `Beside: ${name}` });

  it("leaves the main area as it was, one thing at a time, until it is closed", async () => {
    await open();
    await userEvent.type(box(), "login{Enter}");
    await screen.findByRole("heading", { name: "Fix the login" });

    await userEvent.keyboard("{Control>}k{/Control}");
    await waitFor(() => expect(options()).toContain("Fix the logindone"));
    await userEvent.type(box(), "number scores{Control>}{Enter}{/Control}");
    const chat = beside("Number roll for scores")!;
    expect(await within(chat).findByRole("form", { name: "Composer" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Fix the login" })).toBeTruthy();

    await userEvent.keyboard("{Control>}k{/Control}");
    await waitFor(() => expect(options()).toContain("Fix the logindone"));
    await userEvent.type(box(), "readme{Control>}{Enter}{/Control}");
    expect(beside("Number roll for scores")).toBeNull();
    expect(within(beside("README.md")!).getByText("The text of README.md")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "README.md" })).toBeNull();

    // It stays in another view, and the keyboard closes it.
    await userEvent.click(screen.getByRole("button", { name: "Usage" }));
    expect(beside("README.md")).not.toBeNull();
    await userEvent.keyboard("{Control>}k{/Control}");
    await userEvent.type(box(), ">close{Enter}");
    expect(beside("README.md")).toBeNull();
  });

  it("shows a workflow or a memory", async () => {
    await open();
    await userEvent.type(box(), "debug{Control>}{Enter}{/Control}");
    expect(await within(beside("debug")!).findByRole("heading", { name: "Debug" })).toBeTruthy();
    expect(screen.getByRole("main", { name: "New chat" })).toBeTruthy();
    await userEvent.keyboard("{Control>}k{/Control}");
    await waitFor(() => expect(options()).toContain("Fix the logindone"));
    await userEvent.type(box(), "rolling{Control>}{Enter}{/Control}");
    expect(
      await within(beside("Rolling releases")!).findByRole("region", { name: "Rolling releases" }),
    ).toBeTruthy();
  });
});

describe("a source that can't be read", () => {
  it("says so, and the others still work", async () => {
    answers["/api/memory"] = new Error("agentd did not answer");
    await open();
    expect(screen.getByText("Memory could not be read: agentd did not answer")).toBeTruthy();
    await userEvent.type(box(), "roll");
    expect(options()).toHaveLength(3);
  });

  it("searches files and commands while the service is not up", async () => {
    window.openfleet.agentd.current = async () => null;
    render(<App />);
    await screen.findByTestId("shell");
    await userEvent.keyboard("{Control>}k{/Control}");
    expect(await screen.findByText(/^Waiting for the service:/)).toBeTruthy();
    await userEvent.type(box(), "readme");
    expect(options()).toEqual(["README.md"]);
  });

  it("says when the folder has more files than are searched", async () => {
    window.openfleet.folder.files = async () => ({ paths: ["a.ts", "b.ts"], truncated: true });
    await open();
    expect(screen.getByText("Only the first 2 files of this folder are searched.")).toBeTruthy();
  });
});
