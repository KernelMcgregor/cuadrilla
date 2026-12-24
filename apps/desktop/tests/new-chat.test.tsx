// @vitest-environment jsdom
// New chat: the composer that starts a chat, its pickers, and the issue cards it starts from.

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GitGraph } from "../src/main/git";
import type { ServiceStatus } from "../src/main/service";
import type { ListedIssue, TrackersState } from "../src/main/trackers";
import { NewChat } from "../src/renderer/chats/NewChat";
import { closeNewChat, newChatShown, openNewChat } from "../src/renderer/chats/newChatStore";
import { RevealContext } from "../src/renderer/layout/reveal";
import { selectedAgent } from "../src/renderer/session/selection";
import type { LiveState } from "../src/renderer/tasks/state";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit } from "./fixtures/git";
import { live } from "./fixtures/live";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};
const CHATS = "/api/projects/my-app/chats";
const WORKFLOWS = ["default", "solo"].map((name) => ({
  name,
  description: `The ${name} workflow`,
  origin: "built-in",
  file: `${name}.yaml`,
  text: `name: ${name}\n`,
  data: {},
}));

function issue(key: string, fields: Partial<ListedIssue> = {}): ListedIssue {
  return {
    key,
    title: `Issue ${key}`,
    body: `The body of ${key}`,
    state: "open",
    status: null,
    labels: ["bug"],
    assignees: [],
    milestone: null,
    parent: null,
    subIssues: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: `2026-12-${key.padStart(2, "0")}T00:00:00Z`,
    url: `https://github.com/my-org/my-app/issues/${key}`,
    source: "github",
    pending: false,
    ...fields,
  };
}

let call: ReturnType<typeof vi.fn>;
let link: ReturnType<typeof vi.fn>;
let reveal: ReturnType<typeof vi.fn>;
let tracked: TrackersState;
let pushStatus: (status: ServiceStatus) => void;

function setup(state: LiveState = live([])) {
  window.openfleet = {
    ...window.openfleet,
    folder: {
      ...fakeFolder(),
      files: async () => ({ paths: ["src/login.ts", "README.md"], truncated: false }),
    },
    dictation: fakeDictation().api,
    service: {
      status: async () => RUNNING,
      onStatus: (callback) => {
        pushStatus = callback;
        return () => {};
      },
    },
    agentd: {
      call: call as never,
      current: async () => state,
      onState: () => () => {},
      watchEvents: () => () => {},
      watchChat: () => () => {},
    },
    git: {
      ...noGit(),
      graph: async () =>
        ({
          branches: [{ name: "main" }, { name: "orch/fix-login-3f2a" }, { name: "release" }],
        }) as GitGraph,
    },
    issues: {
      state: async () => tracked,
      onChange: () => () => {},
      link,
    } as unknown as typeof window.openfleet.issues,
  };
  const manage = vi.fn();
  render(
    <RevealContext.Provider value={reveal as never}>
      <NewChat folder="my-app" onManageWorkflows={manage} />
    </RevealContext.Provider>,
  );
  return { manage, user: userEvent.setup() };
}

const box = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
const send = () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
const posted = () => call.mock.calls.filter(([method]) => method === "POST");

beforeEach(() => {
  call = vi.fn(async (method: string, path: string) => {
    if (method === "POST" && path === CHATS) return { chat: { id: "fix-login-3f2a" } };
    if (path.startsWith("/api/workflows")) return { workflows: WORKFLOWS };
    throw new Error(`no reply for ${path}`);
  });
  link = vi.fn(async () => null);
  reveal = vi.fn();
  tracked = { sources: [], issues: [], links: [], problem: null, columns: [], moves: [] };
  openNewChat();
});

afterEach(() => {
  cleanup();
  closeNewChat();
});

describe("NewChat", () => {
  it("asks what to work on, with Auto and the base branch picked", async () => {
    setup();
    expect(screen.getByRole("heading", { name: "What should we work on in my-app?" })).toBeTruthy();
    expect(document.activeElement).toBe(box());
    expect(screen.getByRole("button", { name: "Workflow: Auto" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Branch from main" })).toBeTruthy();
    expect(send().disabled).toBe(true);
  });

  it("starts the chat with the message, then opens it", async () => {
    const { user } = setup();
    await user.type(box(), "Fix the login redirect");
    await waitFor(() => expect(send().disabled).toBe(false));
    await user.click(send());

    expect(posted()).toEqual([["POST", CHATS, { message: "Fix the login redirect" }]]);
    await waitFor(() => expect(selectedAgent()).toBe("fix-login-3f2a"));
    expect(reveal).toHaveBeenCalledWith("chat");
    expect(newChatShown()).toBeNull();
    expect(box().value).toBe("");
  });

  it("sends with Enter, and Shift+Enter starts a new line", async () => {
    const { user } = setup();
    await waitFor(() => expect(call).toHaveBeenCalled());
    await user.type(box(), "First{Shift>}{Enter}{/Shift}second{Enter}");
    await waitFor(() => expect(posted()).toEqual([["POST", CHATS, { message: "First\nsecond" }]]));
  });

  it("picks a workflow from their descriptions, or manages them", async () => {
    const { user, manage } = setup();
    await user.click(screen.getByRole("button", { name: "Workflow: Auto" }));
    const menu = screen.getByRole("menu", { name: "Workflow" });
    const items = [...menu.querySelectorAll("button")];
    expect(items.map((item) => item.textContent)).toEqual([
      "AutoThe folder's default, else the lead picks one",
      "defaultThe default workflow",
      "soloThe solo workflow",
      "Manage workflows…",
    ]);
    expect(items[0].getAttribute("aria-checked")).toBe("true");
    await user.click(within(menu).getByRole("menuitemcheckbox", { name: /^solo/ }));
    await user.type(box(), "Fix it{Enter}");
    await waitFor(() =>
      expect(posted()).toEqual([["POST", CHATS, { message: "Fix it", workflow: "solo" }]]),
    );

    await user.click(screen.getByRole("button", { name: "Workflow: solo" }));
    await user.click(screen.getByRole("menuitem", { name: "Manage workflows…" }));
    expect(manage).toHaveBeenCalled();
  });

  it("starts from another branch of the folder, not one of the agents'", async () => {
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: "Branch from main" }));
    const menu = screen.getByRole("menu", { name: "Branch" });
    expect(within(menu).getAllByRole("menuitemcheckbox").map((item) => item.textContent)).toEqual([
      "main",
      "release",
    ]);
    await user.click(within(menu).getByRole("menuitemcheckbox", { name: "release" }));
    await user.type(box(), "Patch the release{Enter}");
    await waitFor(() =>
      expect(posted()).toEqual([
        ["POST", CHATS, { message: "Patch the release", branch: "release" }],
      ]),
    );
  });

  it("starts from the branch it was opened on, a pull request's from Source control", async () => {
    openNewChat(null, null, "release");
    const { user } = setup();
    expect(await screen.findByRole("button", { name: "Branch from release" })).toBeTruthy();
    await user.type(box(), "Review the release{Enter}");
    await waitFor(() =>
      expect(posted()).toEqual([
        ["POST", CHATS, { message: "Review the release", branch: "release" }],
      ]),
    );
  });

  it("has no branch to pick in a folder without Git", async () => {
    const project = { name: "my-app", path: "~/src/my-app", base_branch: "main", agents: [] };
    setup(live([], { projects: [{ ...project, git: false }] }));
    await waitFor(() => expect(call).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /^Branch from/ })).toBeNull();
    expect(screen.getByText(/its own lead agent\. The workflow/)).toBeTruthy();
  });

  it("attaches a file of the folder", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Attach" }));
    await user.click(screen.getByRole("menuitem", { name: "File…" }));
    const picker = screen.getByRole("group", { name: "Attach a file" });
    await user.type(within(picker).getByRole("combobox"), "nope.md{Enter}");
    expect(within(picker).getByRole("alert").textContent).toBe("nope.md is not a file of my-app.");
    await user.clear(within(picker).getByRole("combobox"));
    await user.type(within(picker).getByRole("combobox"), "src/login.ts{Enter}");
    const attached = screen.getByRole("list", { name: "Attachments" });
    expect(within(attached).getByRole("listitem").textContent).toContain("src/login.ts");

    await user.click(send());
    await waitFor(() =>
      expect(posted()).toEqual([
        ["POST", CHATS, { message: "Attached file: `src/login.ts` (in your worktree)" }],
      ]),
    );
  });

  it("offers the newest open issues with no chat, and starts from one", async () => {
    tracked = {
      sources: [],
      problem: null,
      columns: [],
      moves: [],
      issues: [
        issue("3"),
        issue("12", { title: "Team logos in the score row", labels: ["feature"] }),
        issue("5", { state: "closed" }),
        issue("7"),
        issue("9"),
        issue("1"),
      ],
      links: [{ source: "github", key: "9", url: null, chat: "lead-1a2b" }],
    };
    const { user } = setup();
    const cards = within(await screen.findByRole("region", { name: "Start from an issue" }));
    expect(cards.getAllByRole("button").map((card) => card.textContent)).toEqual([
      "#12 · featureTeam logos in the score row",
      "#7 · bugIssue 7",
      "#3 · bugIssue 3",
    ]);

    const card = cards.getByRole("button", { name: /Team logos/ });
    await user.click(card);
    expect(card.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("list", { name: "Attachments" }).textContent).toContain(
      "#12 Team logos in the score row",
    );
    await user.click(send());

    await waitFor(() => expect(posted()).toHaveLength(1));
    const message = (posted()[0][2] as { message: string }).message;
    expect(message.split("\n")[0]).toBe("Work on issue #12.");
    expect(message).toContain("https://github.com/my-org/my-app/issues/12");
    expect(message).toContain(
      'source="issue #12">\nTeam logos in the score row\n\nThe body of 12\n',
    );
    await waitFor(() => expect(link).toHaveBeenCalledWith("github", "12", "fix-login-3f2a", undefined));
  });

  it("tells the same number of two repositories apart", async () => {
    tracked.issues = [
      issue("12", { repo: "frontend", title: "Dark theme" }),
      issue("12", { repo: "backend", title: "Rate limit" }),
      issue("9", { repo: "backend", title: "Has a chat" }),
    ];
    tracked.links = [
      { source: "github", key: "9", repo: "backend", url: null, chat: "lead-1a2b" },
      { source: "github", key: "12", repo: "other", url: null, chat: "lead-1a2b" },
    ];
    const { user } = setup();
    const cards = within(await screen.findByRole("region", { name: "Start from an issue" }));
    expect(cards.getAllByRole("button")).toHaveLength(2);
    const back = cards.getByRole("button", { name: /^backend #12/ });
    await user.click(back);
    expect(back.getAttribute("aria-pressed")).toBe("true");
    const front = cards.getByRole("button", { name: /^frontend #12/ });
    expect(front.getAttribute("aria-pressed")).toBe("false");
    await user.click(send());
    await waitFor(() =>
      expect(link).toHaveBeenCalledWith("github", "12", "fix-login-3f2a", "backend"),
    );
    const message = (posted()[0][2] as { message: string }).message;
    expect(message.split("\n")[0]).toBe("Work on issue backend #12.");
  });

  it("lets an issue go again", async () => {
    tracked.issues = [issue("12")];
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: /Issue 12/ }));
    await user.click(screen.getByRole("button", { name: "Remove #12" }));
    expect(newChatShown()).toEqual({ issue: null, workflow: null, branch: null });
    expect(send().disabled).toBe(true);
  });

  it("picks the workflow an issue asks for when the folder has it, once", async () => {
    call.mockImplementation(async (method: string, path: string) => {
      if (method === "POST" && path === CHATS) return { chat: { id: "fix-login-3f2a" } };
      if (path.startsWith("/api/workflows")) {
        return { workflows: [...WORKFLOWS, { ...WORKFLOWS[0], name: "debug" }] };
      }
      return null;
    });
    openNewChat(issue("12"), "debug");
    const { user } = setup();
    expect(await screen.findByRole("button", { name: "Workflow: debug" })).toBeTruthy();
    await user.click(send());
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0][2]).toMatchObject({ workflow: "debug" });

    // Your own pick stays.
    await user.click(screen.getByRole("button", { name: "Workflow: debug" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: /^solo/ }));
    expect(screen.getByRole("button", { name: "Workflow: solo" })).toBeTruthy();
  });

  it("stays on Auto when the folder has no such workflow", async () => {
    openNewChat(issue("12"), "debug");
    const { user } = setup();
    expect(await screen.findByRole("list", { name: "Attachments" })).toBeTruthy();
    await user.click(send());
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0][2]).not.toHaveProperty("workflow");
    expect(screen.getByRole("button", { name: "Workflow: Auto" })).toBeTruthy();
  });

  it("keeps the message when the service refuses it, and says why", async () => {
    call.mockImplementation(async (method: string, path: string) => {
      if (method === "POST") throw new Error("demo has no branch 'gone'");
      if (path.startsWith("/api/workflows")) return { workflows: WORKFLOWS };
      return null;
    });
    const { user } = setup();
    await user.type(box(), "Fix it{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("demo has no branch 'gone'");
    expect(box().value).toBe("Fix it");
    expect(newChatShown()).not.toBeNull();
  });

  it("sends nothing while the service is down, and reads the workflows when it is back", async () => {
    const { user } = setup();
    await user.type(box(), "Fix it");
    await waitFor(() => expect(send().disabled).toBe(false));
    const reads = () =>
      call.mock.calls.filter(([, path]) => String(path).startsWith("/api/workflows")).length;
    const before = reads();
    act(() => pushStatus({ ...RUNNING, state: "restarting" }));
    expect(send().disabled).toBe(true);
    act(() => pushStatus(RUNNING));
    await waitFor(() => expect(reads()).toBe(before + 1));
    expect(send().disabled).toBe(false);
  });
});

describe("NewChat's program, model and effort", () => {
  /** Claude and Codex signed in, OpenCode not; the folder runs on Claude with Sonnet. */
  function programs(fields: Partial<LiveState> = {}): LiveState {
    const state = live([], {
      providers: [
        {
          name: "claude",
          label: "Claude Code",
          usable: true,
          models: [
            { value: "opus", label: "Opus" },
            { value: "sonnet", label: "Sonnet" },
          ],
          efforts: ["low", "medium", "high"],
        },
        {
          name: "codex",
          label: "Codex",
          usable: true,
          models: [{ value: "gpt-6", label: "GPT-6" }],
          efforts: ["low", "high"],
        },
        { name: "opencode", label: "OpenCode", usable: false, models: [], efforts: ["low"] },
      ],
      settings: {
        global: { lead: { claude: { effort: "high" } } },
        projects: { "my-app": { lead: { claude: { model: "sonnet" } } } },
      },
      ...fields,
    });
    state.projects[0].default_provider = "claude";
    return state;
  }
  const items = (name: string) =>
    within(screen.getByRole("menu", { name }))
      .getAllByRole("menuitemcheckbox")
      .map((item) => [item.textContent, item.getAttribute("aria-checked")]);

  it("shows the folder's, and sends none of them unless changed", async () => {
    const { user } = setup(programs());
    await user.click(await screen.findByRole("button", { name: "Claude Code" }));
    expect(items("Program")).toEqual([
      ["Claude CodeThe folder's program", "true"],
      ["Codex", "false"],
    ]);
    await user.click(screen.getByRole("button", { name: "Default model" }));
    expect(items("Model")[0]).toEqual(["DefaultThe folder's: Sonnet", "true"]);
    await user.click(screen.getByRole("button", { name: "Default effort" }));
    expect(items("Effort")[0]).toEqual(["DefaultThe folder's: high", "true"]);

    await user.type(box(), "Fix it{Enter}");
    await waitFor(() => expect(posted()).toEqual([["POST", CHATS, { message: "Fix it" }]]));
  });

  it("starts the chat on another program, with its model and effort", async () => {
    const { user } = setup(programs());
    await user.click(await screen.findByRole("button", { name: "Default effort" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: "high" }));
    await user.click(screen.getByRole("button", { name: "Claude Code" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Codex" }));
    // Codex has high too, so the effort stays; the models are Codex's own.
    expect(screen.getByRole("button", { name: "Effort: high" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Default model" }));
    expect(items("Model")).toEqual([
      ["DefaultThe program's own", "true"],
      ["GPT-6gpt-6", "false"],
    ]);
    await user.click(screen.getByRole("menuitemcheckbox", { name: /^GPT-6/ }));
    await user.type(box(), "Fix it{Enter}");
    await waitFor(() =>
      expect(posted()).toEqual([
        ["POST", CHATS, { message: "Fix it", provider: "codex", model: "gpt-6", effort: "high" }],
      ]),
    );
  });

  it("sends the program with a model chosen on the folder's", async () => {
    const { user } = setup(programs());
    await user.click(await screen.findByRole("button", { name: "Default model" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: /^Opus/ }));
    await user.type(box(), "Fix it{Enter}");
    await waitFor(() =>
      expect(posted()).toEqual([
        ["POST", CHATS, { message: "Fix it", provider: "claude", model: "opus" }],
      ]),
    );
  });

  it("runs on the first program signed in when the folder's is not", async () => {
    const state = programs();
    state.projects[0].default_provider = "opencode";
    const { user } = setup(state);
    await user.click(await screen.findByRole("button", { name: "Claude Code" }));
    expect(items("Program").map(([text]) => text)).toEqual([
      "Claude CodeThe folder's program",
      "Codex",
    ]);
  });

  it("offers no program before the service lists one", async () => {
    setup(programs({ providers: [] }));
    await screen.findByRole("button", { name: "Workflow: Auto" });
    expect(screen.queryByRole("button", { name: "Default model" })).toBeNull();
  });
});
