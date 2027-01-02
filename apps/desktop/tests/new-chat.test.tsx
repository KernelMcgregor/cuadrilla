// @vitest-environment jsdom
// New chat: the composer that starts a chat, its pickers, and the issue cards it starts from.

import {
  act,
  type BoundFunctions,
  cleanup,
  type queries,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GitGraph } from "../src/main/git";
import type { ServiceStatus } from "../src/main/service";
import type { ListedIssue, TrackersState } from "../src/main/trackers";
import { NewChat } from "../src/renderer/chats/NewChat";
import { closeNewChat, newChatShown, openNewChat, openNewChatAgain, openNewChatAbout } from "../src/renderer/chats/newChatStore";
import { RevealContext } from "../src/renderer/layout/reveal";
import { selectedAgent } from "../src/renderer/session/selection";
import type { LiveState } from "../src/renderer/tasks/state";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit } from "./fixtures/git";
import { live } from "./fixtures/live";
import { profile } from "./fixtures/profile";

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
const settings = () => screen.getByRole("button", { name: /^Runs with: / });
const summary = () => settings().getAttribute("aria-label");
const panel = () => within(screen.getByRole("dialog", { name: "Chat settings" }));
const rows = () =>
  panel()
    .getAllByRole("button", { name: /^(Model|Workflow|Branch)/ })
    .map((row) => row.textContent);
/** Opens a row's list, from the panel closed or open. */
async function list(user: ReturnType<typeof userEvent.setup>, name: string) {
  if (screen.queryByRole("dialog", { name: "Chat settings" }) === null) await user.click(settings());
  await user.click(panel().getByRole("button", { name: new RegExp(`^${name}`) }));
  return within(screen.getByRole("menu", { name }));
}
const options = (menu: BoundFunctions<typeof queries>) =>
  menu.getAllByRole("menuitemradio").map((item) => item.textContent);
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
  tracked = { sources: [], issues: [], links: [], problems: { github: null, linear: null }, columns: [], moves: [] };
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
    await waitFor(() => expect(summary()).toBe("Runs with: claude · Auto"));
    await userEvent.click(settings());
    expect(rows()).toEqual(["ModelDefaultclaude", "WorkflowAuto", "Branchfrom main"]);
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

  it("begins with what it was opened to ask about, after what was written", async () => {
    openNewChatAbout("About Orders router: ");
    setup();
    await waitFor(() => expect(box().value).toBe("About Orders router: "));
    await userEvent.type(box(), "why?");
    act(() => openNewChatAbout("About Postgres: "));
    expect(box().value).toBe("About Orders router: why?\n\nAbout Postgres: ");
  });

  it("sends with Enter, and Shift+Enter starts a new line", async () => {
    const { user } = setup();
    await waitFor(() => expect(call).toHaveBeenCalled());
    await user.type(box(), "First{Shift>}{Enter}{/Shift}second{Enter}");
    await waitFor(() => expect(posted()).toEqual([["POST", CHATS, { message: "First\nsecond" }]]));
  });

  it("picks a workflow by its name alone, or manages them", async () => {
    const { user, manage } = setup();
    await waitFor(() => expect(call).toHaveBeenCalled());
    const menu = await list(user, "Workflow");
    expect(options(menu)).toEqual(["Auto", "Default", "Solo"]);
    expect(menu.getByRole("menuitemradio", { name: "Auto", checked: true })).toBe(
      document.activeElement,
    );
    await user.click(menu.getByRole("menuitemradio", { name: "Solo" }));
    // Back at the rows, on the one it came from.
    expect(document.activeElement?.textContent).toBe("WorkflowSolo");
    expect(summary()).toMatch(/ · Solo$/);
    await user.type(box(), "Fix it{Enter}");
    await waitFor(() =>
      expect(posted()).toEqual([["POST", CHATS, { message: "Fix it", workflow: "solo" }]]),
    );

    await user.click((await list(user, "Workflow")).getByRole("menuitem", { name: "Manage workflows…" }));
    expect(manage).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("gives this chat a profile of its own, and none when it is the folder's", async () => {
    call.mockImplementation(async (method: string, path: string) => {
      if (method === "POST") return { chat: { id: "fix-login-3f2a" } };
      if (path === "/api/automation?project=my-app") return profile("review");
      return { workflows: WORKFLOWS };
    });
    const { user } = setup();
    await user.click(settings());
    const row = await panel().findByRole("button", { name: /^Profile/ });
    expect(row.textContent).toBe("ProfileReviewthis chat only");
    let menu = await list(user, "Profile");
    expect(options(menu)).toEqual(["Hands-on", "Review", "Autopilot"]);
    await user.click(menu.getByRole("menuitemradio", { name: "Autopilot" }));
    expect(panel().getByRole("button", { name: /^Profile/ }).textContent).toContain("Autopilot");
    await user.type(box(), "Ship it{Enter}");
    await waitFor(() =>
      expect(posted()).toEqual([["POST", CHATS, { message: "Ship it", profile: "autopilot" }]]),
    );

    // The next chat starts from the folder's again, and picking that one sends nothing.
    menu = await list(user, "Profile");
    await user.click(menu.getByRole("menuitemradio", { name: "Review", checked: true }));
    await user.type(box(), "And this{Enter}");
    await waitFor(() => expect(posted().at(-1)).toEqual(["POST", CHATS, { message: "And this" }]));
  });

  it("shows what a skill says otherwise than the profile picked for the chat", async () => {
    const conflict = {
      dial: "pull_request",
      value: "ready",
      skill: "release",
      file: ".claude/skills/release/SKILL.md",
      line: "When the tests pass, open a pull request.",
      profile_wins: false,
    };
    const project = "/api/automation?project=my-app";
    call.mockImplementation(async (method: string, path: string) => {
      if (method === "POST") return null;
      if (path === project) return profile("autopilot");
      if (path === `${project}&preset=hands-on`) {
        return profile("hands-on", {}, { conflicts: [conflict] });
      }
      return { workflows: WORKFLOWS };
    });
    const { user } = setup();
    await user.click(settings());
    await panel().findByRole("button", { name: /^Profile/ });
    expect(panel().queryByRole("switch")).toBeNull();
    const menu = await list(user, "Profile");
    await user.click(menu.getByRole("menuitemradio", { name: "Hands-on" }));
    expect(await panel().findByText(conflict.line)).toBeTruthy();
    await user.click(panel().getByRole("switch", { name: /profile wins over the release skill/ }));
    const profile_wins = { dial: conflict.dial, file: conflict.file, on: true };
    expect(posted()).toEqual([["POST", "/api/automation", { project: "my-app", profile_wins }]]);
  });

  it("goes back a step with Escape or Back, then closes; so does a click elsewhere", async () => {
    const { user } = setup();
    await list(user, "Workflow");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Default");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    await list(user, "Workflow");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("menu")).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(settings());

    await user.click(settings());
    await user.click(box());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says in their list why the workflows could not be read", async () => {
    call.mockImplementation(async () => {
      throw new Error("The service did not answer.");
    });
    const { user } = setup();
    await waitFor(() => expect(call).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).toBeNull();
    const menu = await list(user, "Workflow");
    expect(options(menu)).toEqual(["Auto"]);
    expect(screen.getByRole("alert").textContent).toBe("The service did not answer.");
  });

  it("starts from another branch of the folder, not one of the agents'", async () => {
    const { user } = setup();
    await waitFor(() => expect(call).toHaveBeenCalled());
    const menu = await list(user, "Branch");
    expect(options(menu)).toEqual(["main", "release"]);
    await user.click(menu.getByRole("menuitemradio", { name: "release" }));
    expect(rows()).toContain("Branchfrom release");
    await user.type(box(), "Patch the release{Enter}");
    await waitFor(() =>
      expect(posted()).toEqual([
        ["POST", CHATS, { message: "Patch the release", branch: "release" }],
      ]),
    );
  });

  it("starts from the project's work branch, and from the default one when you pick it", async () => {
    const work = { branch: "develop", source: "you", skill: null };
    const repos = [{ name: null, work, release: { ...work, branch: "main" }, branches: [] }];
    const answer = call.getMockImplementation()!;
    call.mockImplementation(async (method: string, path: string, body?: unknown) =>
      path.endsWith("/branch-flow")
        ? { repos, prefixes: [], protected: [] }
        : (answer as (...args: unknown[]) => unknown)(method, path, body),
    );
    try {
      const { user } = setup();
      await user.click(settings());
      await waitFor(() => expect(rows()).toContain("Branchfrom develop"));
      await user.click(settings());
      const menu = await list(user, "Branch");
      expect(options(menu)).toEqual(["develop", "main", "release"]);
      await user.click(menu.getByRole("menuitemradio", { name: "main" }));
      await user.type(box(), "Fix it{Enter}");
      await waitFor(() =>
        expect(posted()).toEqual([["POST", CHATS, { message: "Fix it", branch: "main" }]]),
      );
    } finally {
      call.mockImplementation(answer);
    }
  });

  it("starts from the branch it was opened on, a pull request's from Source control", async () => {
    openNewChat(null, null, "release");
    const { user } = setup();
    await waitFor(() => expect((settings() as HTMLButtonElement).disabled).toBe(false));
    await user.click(settings());
    await waitFor(() => expect(rows()).toContain("Branchfrom release"));
    await user.type(box(), "Review the release{Enter}");
    await waitFor(() =>
      expect(posted()).toEqual([
        ["POST", CHATS, { message: "Review the release", branch: "release" }],
      ]),
    );
  });

  it("says why a chat asked for elsewhere didn't start, with its issue", async () => {
    openNewChatAgain(issue("12"), null, "#12 is filed, but its chat didn’t start: No program can run.");
    setup();
    expect((await screen.findByRole("alert")).textContent).toContain("its chat didn’t start");
  });

  it("has no branch to pick in a folder without Git", async () => {
    const project = { name: "my-app", path: "~/src/my-app", base_branch: "main", agents: [] };
    setup(live([], { projects: [{ ...project, git: false }] }));
    await waitFor(() => expect(call).toHaveBeenCalled());
    await userEvent.click(settings());
    expect(rows()).toEqual(["ModelDefaultclaude", "WorkflowAuto"]);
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
      problems: { github: null, linear: null },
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
    expect(cards.getByRole("heading", { name: "Start from an issue" })).toBeTruthy();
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
    expect(newChatShown()).toEqual({ issue: null, workflow: null, branch: null, repo: null });
    expect(send().disabled).toBe(true);
  });

  it("starts from a branch of one repository in a folder of several, until you say not to", async () => {
    const state = live([]);
    Object.assign(state.projects[0], {
      base_branch: "",
      git: false,
      repos: ["backend", "frontend"].map((name) => ({ name, path: `/w/${name}`, branch: "main" })),
    });
    openNewChat(null, null, "pr-9", "frontend");
    const { user } = setup(state);
    await user.type(box(), "Go on");
    await user.click(send());
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0][2]).toMatchObject({ branch: "pr-9", repo: "frontend" });
    await user.click(settings());
    expect(rows()).toContain("Branchfrontend from pr-9");
    const menu = await list(user, "Branch");
    await user.click(menu.getByRole("menuitemradio", { name: "The work branch" }));
    expect(rows().some((row) => row?.startsWith("Branch"))).toBe(false);
    await user.type(box(), "Again");
    await user.click(send());
    await waitFor(() => expect(posted()).toHaveLength(2));
    expect(posted()[1][2]).not.toHaveProperty("repo");
    expect(posted()[1][2]).not.toHaveProperty("branch");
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
    await waitFor(() => expect(summary()).toMatch(/ · Debug$/));
    await user.click(send());
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0][2]).toMatchObject({ workflow: "debug" });

    // Your own pick stays.
    await user.click((await list(user, "Workflow")).getByRole("menuitemradio", { name: "Solo" }));
    expect(summary()).toMatch(/ · Solo$/);
  });

  it("stays on Auto when the folder has no such workflow", async () => {
    openNewChat(issue("12"), "debug");
    const { user } = setup();
    expect(await screen.findByRole("list", { name: "Attachments" })).toBeTruthy();
    await user.click(send());
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0][2]).not.toHaveProperty("workflow");
    expect(summary()).toMatch(/ · Auto$/);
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
          efforts: ["low", "medium", "high", "xhigh", "max"],
        },
        {
          name: "codex",
          label: "Codex",
          usable: true,
          models: [{ value: "gpt-6", label: "GPT-6" }],
          efforts: ["low", "high", "xhigh"],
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
  const efforts = () =>
    within(panel().getByRole("group", { name: "Effort" }))
      .getAllByRole("button")
      .map((each) => [each.textContent, each.getAttribute("aria-pressed") === "true"]);
  const effort = (name: string) => panel().getByRole("button", { name });
  const ready = () => waitFor(() => expect(summary()).toMatch(/Sonnet/));

  it("shows the folder's, and sends none of them unless changed", async () => {
    const { user } = setup(programs());
    await waitFor(() => expect(summary()).toBe("Runs with: Sonnet · High · Auto"));
    await user.click(settings());
    expect(rows()[0]).toBe("ModelSonnetClaude Code");
    expect(efforts()).toEqual([
      ["Low", false],
      ["Medium", false],
      ["High", true],
      ["Max", false],
    ]);
    const menu = await list(user, "Model");
    expect(options(menu)).toEqual(["Sonnet", "Opus", "Default", "GPT-6"]);
    expect(menu.getByRole("menuitemradio", { checked: true }).textContent).toBe("Sonnet");

    // Changed and changed back is not changed.
    await user.click(menu.getByRole("menuitemradio", { name: "Opus" }));
    await user.click((await list(user, "Model")).getByRole("menuitemradio", { name: "Sonnet" }));
    await user.click(effort("Low"));
    await user.click(effort("High"));
    await user.type(box(), "Fix it{Enter}");
    await waitFor(() => expect(posted()).toEqual([["POST", CHATS, { message: "Fix it" }]]));
  });

  it("starts the chat on another program, with its model and effort", async () => {
    const { user } = setup(programs());
    await ready();
    await user.click(settings());
    await user.click(effort("Low"));
    const codex = within((await list(user, "Model")).getByRole("group", { name: "Codex" }));
    await user.click(codex.getByRole("menuitemradio", { name: "GPT-6" }));
    // Codex has low too, so the effort stays; its top one is not called max.
    expect(summary()).toBe("Runs with: GPT-6 · Low · Auto");
    expect(efforts().map(([text]) => text)).toEqual(["Low", "High", "Extra high"]);
    await user.type(box(), "Fix it{Enter}");
    await waitFor(() =>
      expect(posted()).toEqual([
        ["POST", CHATS, { message: "Fix it", provider: "codex", model: "gpt-6", effort: "low" }],
      ]),
    );
  });

  it("names the program when its model is its own, and undoes an effort with none set", async () => {
    const { user } = setup(programs());
    await ready();
    await user.click((await list(user, "Model")).getByRole("menuitemradio", { name: "Default" }));
    expect(summary()).toBe("Runs with: Codex · Auto");
    expect(rows()[0]).toBe("ModelDefaultCodex");
    await user.click(effort("High"));
    expect(summary()).toBe("Runs with: Codex · High · Auto");
    await user.click(effort("High"));
    await user.type(box(), "Fix it{Enter}");
    await waitFor(() =>
      expect(posted()).toEqual([["POST", CHATS, { message: "Fix it", provider: "codex" }]]),
    );
  });

  it("sends the program with a model chosen on the folder's", async () => {
    const { user } = setup(programs());
    await ready();
    await user.click((await list(user, "Model")).getByRole("menuitemradio", { name: "Opus" }));
    await user.type(box(), "Fix it{Enter}");
    await waitFor(() =>
      expect(posted()).toEqual([
        ["POST", CHATS, { message: "Fix it", provider: "claude", model: "opus" }],
      ]),
    );
  });

  it("shows a name once when an alias and its version share it", async () => {
    const state = programs();
    state.providers[0].models = [
      { value: "sonnet", label: "Sonnet 5.5" },
      { value: "claude-sonnet-5-5", label: "Sonnet 5.5" },
    ];
    const { user } = setup(state);
    await ready();
    const claude = (await list(user, "Model")).getByRole("group", { name: "Claude Code" });
    expect(options(within(claude))).toEqual(["Sonnet 5.5"]);
  });

  it("runs on the first program signed in when the folder's is not", async () => {
    const state = programs();
    state.projects[0].default_provider = "opencode";
    const { user } = setup(state);
    await ready();
    const menu = await list(user, "Model");
    expect(menu.getAllByRole("group").map((each) => each.getAttribute("aria-label"))).toEqual([
      "Claude Code",
      "Codex",
    ]);
  });

  it("offers no program before the service lists one", async () => {
    const { user } = setup(programs({ providers: [] }));
    await waitFor(() => expect((settings() as HTMLButtonElement).disabled).toBe(false));
    expect(summary()).toBe("Runs with: Auto");
    await user.click(settings());
    expect(rows()).toEqual(["WorkflowAuto", "Branchfrom main"]);
    expect(panel().queryByRole("group", { name: "Effort" })).toBeNull();
  });
});
