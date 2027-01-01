// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { allowed } from "../src/main/agentd";
import type { ServiceStatus } from "../src/main/service";
import {
  asEntries,
  cameFrom,
  countKinds,
  dayOf,
  entriesOf,
  kindOf,
  memoryPath,
  reasons,
  usedBy,
  waitingCards,
  waitingWords,
  whereKept,
  type MemoryEntry,
} from "../src/renderer/memory/memory";
import { GLOSSARY, type Word } from "../src/renderer/design/glossary";
import { MemoryView } from "../src/renderer/memory/MemoryView";
import type { DecisionView, LiveState } from "../src/renderer/tasks/state";
import { fakeDiagram } from "./fixtures/diagram";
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

function entry(id: string, fields: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    scope: "project",
    id,
    file: "general.md",
    title: id.replace(/-/g, " "),
    type: "preference",
    body: `The body of ${id}.`,
    source: "all fonts should be like this",
    origin: "owner, task fix-login-3f2a",
    created: "2026-12-14",
    last_validated: "2026-12-14",
    expires: null,
    paths: null,
    status: "active",
    superseded_by: null,
    active: true,
    flags: [],
    ...fields,
  };
}

function card(id: number, fields: Partial<DecisionView> = {}): DecisionView {
  return {
    id,
    agent_id: "lead-1a2b",
    state: "open",
    project: "my-app",
    kind: "memory",
    question: 'Remember "use pnpm, not npm"? You corrected this 2 times: "no, use pnpm"',
    options: ["This project", "All projects", "Don't remember"],
    recommendation: null,
    candidate: { title: "use pnpm, not npm", body: "use pnpm, not npm.", type: "feedback" },
    ...fields,
  };
}

let entries: MemoryEntry[];
let state: LiveState;
let call: ReturnType<typeof vi.fn>;

beforeEach(() => {
  entries = [
    entry("fonts-are-inter", { scope: "user", flags: ["stale"] }),
    entry("tabs-not-spaces", { type: "decision", flags: ["conflict"] }),
    entry("use-pnpm", {
      scope: "learned",
      file: "corrections.md",
      type: "feedback",
      learned: true,
      source: "no, use pnpm here\nstop running npm install",
      origin: "owner, corrected 2 times",
      corrected: 2,
      chats: ["Fix ESPN adapter"],
      given: 3,
      evidence: [
        { words: "no, use pnpm here", ts: "2026-12-10T10:00:00Z", chat: null },
        { words: "stop running npm install", ts: "2026-12-12T10:00:00Z", chat: "Fix ESPN adapter" },
      ],
    }),
  ];
  state = live([agent("lead-1a2b")]);
  call = vi.fn(async (method: string, _path: string, body?: { id?: string }) => {
    if (method === "GET") return { entries };
    const found = entries.find((each) => each.id === body?.id);
    return { entry: found };
  });
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    forge: noForge(),
    dictation: fakeDictation().api,
    diagram: fakeDiagram(),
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

const gets = () => call.mock.calls.filter(([method]) => method === "GET").map(([, path]) => path);
const entryList = () => screen.findByRole("list", { name: "Memory entries" });
const titles = (list: HTMLElement) =>
  within(list)
    .getAllByRole("button")
    .map((row) => row.querySelector("strong")?.textContent);

describe("memory helpers", () => {
  it("names the project as agentd's routes take it", () => {
    expect(memoryPath("my-app")).toBe("/api/memory?project=my-app");
    expect(allowed("GET", memoryPath("a..b*"))).toBe(true);
  });

  it("reads only a body with a list of entries", () => {
    expect(asEntries(null)).toBeNull();
    expect(asEntries({ entries: "x" })).toBeNull();
    expect(asEntries({ entries: [entry("a")] })).toHaveLength(1);
  });

  it("puts a learned entry under Learned from you, and the others under their type", () => {
    expect(kindOf(entries[2])).toBe("learned");
    // An older agentd says so by the scope alone.
    expect(kindOf(entry("x", { scope: "learned" }))).toBe("learned");
    expect(kindOf(entries[1])).toBe("decision");
    expect(kindOf(entry("x", { type: "whatever" }))).toBeNull();
    expect(countKinds(entries)).toEqual({
      all: 3,
      learned: 1,
      decision: 1,
      // A preference says how things are done.
      convention: 1,
      gotcha: 0,
      map: 0,
      fact: 0,
    });
    expect(kindOf(entry("x", { type: "gotcha" }))).toBe("gotcha");
  });

  it("says when and where an entry came from, and who had it", () => {
    const now = new Date(2026, 11, 14, 9);
    expect(dayOf("2026-12-14", now)).toBe("today");
    expect(dayOf("2026-12-11", now)).toBe("Fri");
    expect(dayOf("2026-12-07", now)).toBe("Dec 7");
    expect(dayOf("2025-12-07", now)).toBe("Dec 7, 2025");
    const from = (fields: Partial<MemoryEntry>) => cameFrom(entry("x", fields)).split(" · ")[0];
    expect(from({ chats: ["A", "B", "C"] })).toBe("From A, B and 1 more");
    expect(from({ origin: "curator" })).toBe("From Curator");
    expect(from({ origin: "owner, added by hand" })).toBe("From you");
    expect(usedBy(entry("x", { given: 1 }))).toBe("Given to every agent here. 1 has had it.");
    expect(usedBy(entry("x", { paths: "web/**" }))).toMatch(/that work on web\/\*\*\.$/);
    const cards = [card(1, { candidate: { learned: true } }), card(2, { candidate: { run: 4 } }), card(3)];
    expect(waitingWords(cards)).toBe("1 from your corrections, 1 from the curator, 1 from your agents");
  });

  it("finds every word of a search, in the title, body or source", () => {
    expect(entriesOf(entries, "all", "npm INSTALL").map((each) => each.id)).toEqual(["use-pnpm"]);
    expect(entriesOf(entries, "decision", "")).toEqual([entries[1]]);
    expect(entriesOf(entries, "decision", "inter")).toEqual([]);
  });

  it("says where an entry is kept and why it was saved", () => {
    expect(whereKept(entries[2])).toBe(".knowledge/learned/corrections.md");
    expect(whereKept(entries[0])).toBe("~/.agents/memory/general.md");
    expect(reasons(entries[2])).toEqual(["no, use pnpm here", "stop running npm install"]);
  });

  it("keeps the open memory cards of the project only", () => {
    const decisions = [
      card(3),
      card(1),
      card(2, { project: "other" }),
      card(4, { kind: "plan" }),
      card(5, { state: "answered" }),
    ];
    expect(waitingCards(live([], { decisions }), "my-app").map((each) => each.id)).toEqual([1, 3]);
    expect(waitingCards(null, "my-app")).toEqual([]);
  });
});

describe("MemoryView", () => {
  it("lists the folder's project's memory, and says it is that project's only", async () => {
    render(<MemoryView />);
    expect(titles(await entryList())).toEqual(["use pnpm", "fonts are inter", "tabs not spaces"]);
    expect(screen.getByText(/my-app only/)).toBeTruthy();
    expect(screen.getByText(/memory is in \.agents\/ and \.knowledge\//)).toBeTruthy();
    expect(gets()).toEqual(["/api/memory?project=my-app"]);
  });

  it("shows the kinds with their counts, and the entries of the one picked", async () => {
    const user = userEvent.setup();
    render(<MemoryView />);
    await entryList();
    const kinds = screen.getByRole("list", { name: "Kinds" });
    const learned = within(kinds).getByRole("button", { name: /Learned from you/ });
    expect(learned.textContent).toContain("1");
    await user.click(learned);
    expect(titles(await entryList())).toEqual(["use pnpm"]);
    expect(screen.getByRole("heading", { name: "Learned from you" })).toBeTruthy();
  });

  const HELD: [string, Word][] = [
    ["Learned from you", "learned from you"],
    ["Decisions", "decision"],
    ["Conventions", "convention"],
    ["Gotchas", "gotcha"],
    ["Code map", "code map"],
    ["Facts", "fact"],
  ];

  it("says what each kind holds, under the pointer and with the keyboard", async () => {
    const user = userEvent.setup();
    entries = [entry("a-fact", { type: "fact" })];
    render(<MemoryView />);
    await entryList();
    const kinds = within(screen.getByRole("list", { name: "Kinds" }));
    for (const [name, word] of HELD) {
      await user.hover(kinds.getByRole("button", { name: new RegExp(name) }));
      await vi.waitFor(() => expect(screen.getByRole("tooltip").textContent).toBe(GLOSSARY[word]));
      await user.unhover(kinds.getByRole("button", { name: new RegExp(name) }));
      await vi.waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    }
    // From the search down the kinds: Everything needs no words.
    await user.click(screen.getByLabelText("Search memory"));
    await user.tab();
    expect(document.activeElement?.textContent).toContain("Everything");
    expect(screen.queryByRole("tooltip")).toBeNull();
    for (const [name, word] of HELD) {
      await user.tab();
      expect(document.activeElement?.textContent).toContain(name);
      expect(screen.getByRole("tooltip").textContent).toBe(GLOSSARY[word]);
    }
  });

  it("says what an entry's kind holds on its badge, a Tab stop beside the list only", async () => {
    const user = userEvent.setup();
    entries = [entry("mind-the-cache", { type: "gotcha" })];
    render(<MemoryView />);
    const onCard = within(await entryList()).getByText("Gotcha");
    expect(onCard.hasAttribute("tabindex")).toBe(false);
    await user.hover(onCard);
    expect((await screen.findByRole("tooltip")).textContent).toBe(GLOSSARY.gotcha);
    await user.unhover(onCard);
    await vi.waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    within(await entryList()).getByRole("button").focus();
    await user.tab();
    expect(document.activeElement).toBe(
      within(screen.getByRole("region", { name: "mind the cache" })).getByText("Gotcha"),
    );
    expect(screen.getByRole("tooltip").textContent).toBe(GLOSSARY.gotcha);
  });

  it("says what the kind chosen holds, for a note and for an edit", async () => {
    const user = userEvent.setup();
    entries = [entry("fonts")];
    render(<MemoryView />);
    await entryList();
    const meaning = (select: HTMLElement) =>
      document.getElementById(select.getAttribute("aria-describedby") ?? "")?.textContent;
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const type = screen.getByLabelText("Type");
    // A preference, an older type.
    expect(meaning(type)).toBeUndefined();
    await user.selectOptions(type, "Code map");
    expect(meaning(type)).toBe(GLOSSARY["code map"]);
    await user.click(screen.getByRole("button", { name: "Add note" }));
    const kind = screen.getByLabelText("Kind");
    expect(meaning(kind)).toBe(GLOSSARY.convention);
    for (const [name, word] of [["Decision", "decision"], ["Gotcha", "gotcha"], ["Code map", "code map"]] as const) {
      await user.selectOptions(kind, name);
      expect(meaning(kind)).toBe(GLOSSARY[word]);
    }
  });

  it("searches", async () => {
    const user = userEvent.setup();
    render(<MemoryView />);
    await entryList();
    await user.type(screen.getByLabelText("Search memory"), "tabs");
    expect(titles(await entryList())).toEqual(["tabs not spaces"]);
    await user.type(screen.getByLabelText("Search memory"), " nothing");
    expect(await screen.findByText("No memory matches.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Show everything" }));
    expect(titles(await entryList())).toHaveLength(3);
  });

  it("shows the entry picked: where it is kept, why it was saved and whom it applies to", async () => {
    const user = userEvent.setup();
    render(<MemoryView />);
    await user.click(within(await entryList()).getByRole("button", { name: /use pnpm/ }));
    const detail = screen.getByRole("region", { name: "use pnpm" });
    expect(within(detail).getByText(".knowledge/learned/corrections.md")).toBeTruthy();
    // The latest first, each with the chat it was said in.
    const said = [...detail.querySelectorAll("li")].map((each) => each.textContent);
    expect(said[0]).toMatch(/^stop running npm installYou, in Fix ESPN adapter · /);
    expect(said[1]).toMatch(/^no, use pnpm hereYou · /);
    const here = within(detail).getByRole("button", { name: "This project" });
    expect(here.getAttribute("aria-pressed")).toBe("true");
    expect(within(detail).getByText("Given to every agent here. 3 have had it.")).toBeTruthy();
    // Still valid is for a stale entry.
    expect(within(detail).queryByRole("button", { name: "Still valid" })).toBeNull();
  });

  it("shows the first entry until you pick one", async () => {
    entries = [entry("older", { created: "2026-12-01" }), entry("newer")];
    render(<MemoryView />);
    expect(titles(await entryList())).toEqual(["newer", "older"]);
    expect(screen.getByRole("region", { name: "newer" })).toBeTruthy();
  });

  it("moves an entry to all your projects, and follows it there", async () => {
    const user = userEvent.setup();
    render(<MemoryView />);
    await user.click(within(await entryList()).getByRole("button", { name: /use pnpm/ }));
    const moved = { ...entries[2], scope: "user" as const };
    call.mockImplementation(async (method: string) => {
      if (method === "GET") return { entries };
      entries = [entries[0], entries[1], moved];
      return { entry: moved };
    });
    await user.click(screen.getByRole("button", { name: "All my projects" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/memory/move", {
      project: "my-app",
      scope: "learned",
      id: "use-pnpm",
      to: "user",
    });
    await vi.waitFor(() =>
      expect(screen.getByRole("button", { name: "All my projects" }).getAttribute("aria-pressed")).toBe(
        "true",
      ),
    );
    expect(screen.getByRole("region", { name: "use pnpm" })).toBeTruthy();
  });

  it("draws an entry's Markdown, in the list too", async () => {
    entries = [entry("tabs", { body: "Use **tabs**." })];
    render(<MemoryView />);
    const list = await entryList();
    expect(within(list).getByText("tabs", { selector: "strong:not(.memory-title *)" })).toBeTruthy();
    const detail = screen.getByRole("region", { name: "tabs" });
    expect(within(detail).getByText("tabs", { selector: "p > strong" })).toBeTruthy();
  });

  it("offers no other place for a private entry", async () => {
    entries = [entry("salary", { scope: "private" })];
    render(<MemoryView />);
    await entryList();
    const applies = screen.getByRole("group", { name: "Applies to" });
    const places = within(applies).getAllByRole("button").map((each) => each.textContent);
    expect(places).toEqual(["Only me, in this project"]);
  });

  it("marks a user entry as for all projects, and a stale one still valid", async () => {
    const user = userEvent.setup();
    render(<MemoryView />);
    await user.click(within(await entryList()).getByRole("button", { name: /fonts are inter/ }));
    const detail = screen.getByRole("region", { name: "fonts are inter" });
    const all = within(detail).getByRole("button", { name: "All my projects" });
    expect(all.getAttribute("aria-pressed")).toBe("true");
    await user.click(within(detail).getByRole("button", { name: "Still valid" }));
    // The user memory is named without a project.
    expect(call).toHaveBeenCalledWith("POST", "/api/memory/validate", {
      project: null,
      scope: "user",
      id: "fonts-are-inter",
    });
    await vi.waitFor(() => expect(gets()).toHaveLength(2));
  });

  it("edits an entry, naming its project", async () => {
    const user = userEvent.setup();
    render(<MemoryView />);
    await user.click(within(await entryList()).getByRole("button", { name: /tabs not spaces/ }));
    const detail = screen.getByRole("region", { name: "tabs not spaces" });
    await user.click(within(detail).getByRole("button", { name: "Edit" }));
    const title = within(detail).getByLabelText("Title");
    await user.clear(title);
    await user.type(title, "Tabs, not spaces");
    await user.type(within(detail).getByLabelText("Paths"), "apps/web/**");
    entries = [entry("tabs-not-spaces", { title: "Tabs, not spaces", type: "decision" })];
    await user.click(within(detail).getByRole("button", { name: "Save" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/memory/edit", {
      project: "my-app",
      scope: "project",
      id: "tabs-not-spaces",
      changes: {
        title: "Tabs, not spaces",
        type: "decision",
        body: "The body of tabs-not-spaces.",
        paths: "apps/web/**",
        expires: "",
      },
    });
    expect(await screen.findByRole("region", { name: "Tabs, not spaces" })).toBeTruthy();
  });

  it("shows agentd's refusal of an edit and keeps the form", async () => {
    const user = userEvent.setup();
    call.mockImplementation(async (method: string) => {
      if (method === "GET") return { entries };
      throw new Error("the body looks like it holds a secret");
    });
    render(<MemoryView />);
    await user.click(within(await entryList()).getByRole("button", { name: /tabs not spaces/ }));
    const detail = screen.getByRole("region", { name: "tabs not spaces" });
    await user.click(within(detail).getByRole("button", { name: "Edit" }));
    await user.click(within(detail).getByRole("button", { name: "Save" }));
    expect((await within(detail).findByRole("alert")).textContent).toMatch(/secret/);
    expect(within(detail).getByLabelText("Title")).toBeTruthy();
  });

  it("forgets an entry only after a confirmation", async () => {
    const user = userEvent.setup();
    render(<MemoryView />);
    await user.click(within(await entryList()).getByRole("button", { name: /use pnpm/ }));
    const detail = screen.getByRole("region", { name: "use pnpm" });
    await user.click(within(detail).getByRole("button", { name: "Forget" }));
    await user.click(within(detail).getByRole("button", { name: "Keep" }));
    expect(call).not.toHaveBeenCalledWith("POST", "/api/memory/delete", expect.anything());
    await user.click(within(detail).getByRole("button", { name: "Forget" }));
    entries = entries.slice(0, 2);
    await user.click(within(detail).getByRole("button", { name: "Forget for good" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/memory/delete", {
      project: "my-app",
      scope: "learned",
      id: "use-pnpm",
    });
    await vi.waitFor(() => expect(screen.queryByRole("region", { name: "use pnpm" })).toBeNull());
  });

  it("hides the entry picked once the kind or search leaves it out", async () => {
    const user = userEvent.setup();
    render(<MemoryView />);
    await user.click(within(await entryList()).getByRole("button", { name: /use pnpm/ }));
    expect(screen.getByRole("region", { name: "use pnpm" })).toBeTruthy();
    const kinds = screen.getByRole("list", { name: "Kinds" });
    await user.click(within(kinds).getByRole("button", { name: /Decisions/ }));
    expect(screen.queryByRole("region", { name: "use pnpm" })).toBeNull();
    await user.click(within(kinds).getByRole("button", { name: /Everything/ }));
    expect(screen.getByRole("region", { name: "use pnpm" })).toBeTruthy();
  });

  it("keeps the entry and says why when forgetting fails", async () => {
    const user = userEvent.setup();
    call.mockImplementation(async (method: string) => {
      if (method === "GET") return { entries };
      throw new Error("the memory file could not be written");
    });
    render(<MemoryView />);
    await user.click(within(await entryList()).getByRole("button", { name: /use pnpm/ }));
    const detail = screen.getByRole("region", { name: "use pnpm" });
    await user.click(within(detail).getByRole("button", { name: "Forget" }));
    await user.click(within(detail).getByRole("button", { name: "Forget for good" }));
    expect((await within(detail).findByRole("alert")).textContent).toMatch(/could not be written/);
    // Still asking: Keep goes back, and nothing was removed.
    expect(within(detail).getByRole("button", { name: "Keep" })).toBeTruthy();
    expect(titles(await entryList())).toContain("use pnpm");
  });

  it("marks an inactive entry", async () => {
    const user = userEvent.setup();
    entries = [entry("old-rule", { active: false, superseded_by: "general.md#new-rule" })];
    render(<MemoryView />);
    await user.click(within(await entryList()).getByRole("button", { name: /old rule/ }));
    expect(screen.getByText("Superseded by general.md#new-rule")).toBeTruthy();
  });

  it("shows the cards waiting for your OK, and keeps one where you choose", async () => {
    const user = userEvent.setup();
    state = live([agent("lead-1a2b")], { decisions: [card(7), card(8, { project: "other" })] });
    render(<MemoryView />);
    await entryList();
    await user.click(screen.getByRole("button", { name: "1 from your agents" }));
    const suggestion = screen.getByRole("article", { name: "use pnpm, not npm" });
    expect(within(suggestion).getByText(/You corrected this 2 times/)).toBeTruthy();
    await user.click(within(suggestion).getByRole("button", { name: "All projects" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/decisions/7/answer", {
      answer: "All projects",
    });
  });

  it("leaves out what waits for your OK while nothing does", async () => {
    render(<MemoryView />);
    await entryList();
    expect(screen.queryByText("Waiting for your OK")).toBeNull();
  });

  it("offers to add a note while there is none, and shows the one added", async () => {
    const user = userEvent.setup();
    entries = [];
    render(<MemoryView />);
    await screen.findByText(
      "What agents learn in my-app shows here, starting with your corrections.",
    );
    await user.click(screen.getByRole("button", { name: "Add a note" }));
    const form = screen.getByRole("form", { name: "Add note" });
    await user.type(within(form).getByLabelText("Title"), "Deploy on Mondays");
    await user.type(within(form).getByLabelText("Note"), "Never on a Friday.");
    await user.selectOptions(within(form).getByLabelText("Kind"), "Decision");
    const added = entry("deploy-on-mondays", { title: "Deploy on Mondays", type: "decision" });
    call.mockImplementation(async (method: string) => {
      if (method === "GET") return { entries };
      entries = [added];
      return { entry: added };
    });
    await user.click(within(form).getByRole("button", { name: "Save note" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/memory/add", {
      project: "my-app",
      scope: "project",
      entry: { title: "Deploy on Mondays", body: "Never on a Friday.", type: "decision" },
    });
    expect(await screen.findByRole("region", { name: "Deploy on Mondays" })).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Add note" })).toBeNull();
  });

  it("adds a note for every project from the header, and says why when it can't", async () => {
    const user = userEvent.setup();
    call.mockImplementation(async (method: string) => {
      if (method === "GET") return { entries };
      throw new Error("body looks like it holds a secret; memory keeps none");
    });
    render(<MemoryView />);
    await entryList();
    await user.click(screen.getByRole("button", { name: "Add note" }));
    const form = screen.getByRole("form", { name: "Add note" });
    await user.type(within(form).getByLabelText("Title"), "The key");
    await user.type(within(form).getByLabelText("Note"), "It is here.");
    await user.selectOptions(within(form).getByLabelText("Applies to"), "All your projects");
    await user.click(within(form).getByRole("button", { name: "Save note" }));
    expect(call).toHaveBeenCalledWith(
      "POST",
      "/api/memory/add",
      expect.objectContaining({ project: null, scope: "user" }),
    );
    expect((await within(form).findByRole("alert")).textContent).toMatch(/secret/);
    expect((within(form).getByLabelText("Note") as HTMLTextAreaElement).value).toBe("It is here.");
    await user.click(within(form).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("form", { name: "Add note" })).toBeNull();
  });

  it("opens the entry the palette asked for", async () => {
    render(<MemoryView show={{ project: "my-app", title: "tabs not spaces" }} />);
    expect(await screen.findByRole("region", { name: "tabs not spaces" })).toBeTruthy();
  });

  it("says when there is nothing, when the listing fails, and when no folder is open", async () => {
    entries = [];
    render(<MemoryView />);
    expect(await screen.findByRole("button", { name: "Add a note" })).toBeTruthy();
    cleanup();
    call.mockRejectedValue(new Error("agentd is not reachable"));
    render(<MemoryView />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/not reachable/);
    call.mockResolvedValue({ entries: [entry("a")] });
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await entryList();
    cleanup();
    state = live([], { projects: [] });
    render(<MemoryView />);
    expect(await screen.findByText("What agents learn in a folder shows here.")).toBeTruthy();
  });
});
