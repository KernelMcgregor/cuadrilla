// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { allowed } from "../src/main/agentd";
import type { ServiceStatus } from "../src/main/service";
import { asEntries, memoryPath, type MemoryEntry } from "../src/renderer/memory/memory";
import { MemoryPanel } from "../src/renderer/memory/MemoryPanel";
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

function entry(id: string, fields: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    scope: "user",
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

let entries: MemoryEntry[];
let call: ReturnType<typeof vi.fn>;

beforeEach(() => {
  entries = [
    entry("fonts-are-inter", { flags: ["stale"] }),
    entry("tabs-not-spaces", { scope: "project", type: "decision", flags: ["conflict"] }),
  ];
  call = vi.fn(async (method: string, _path: string, body?: { id?: string }) => {
    if (method === "GET") return { entries };
    const found = entries.find((each) => each.id === body?.id);
    return { entry: found };
  });
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    dictation: fakeDictation().api,
    issues: noIssues(),
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      watchEvents: () => () => {},
      call: call as unknown as typeof window.openfleet.agentd.call,
      current: async () => live([agent("lead-1a2b")]),
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: noGit(),
    preview: fakePreview().api,
  };
});

afterEach(cleanup);

const gets = () => call.mock.calls.filter(([method]) => method === "GET").map(([, path]) => path);

describe("memory helpers", () => {
  it("writes a search as agentd's routes take it", () => {
    const filters = { project: "", scope: "", type: "", all: false } as const;
    const path = memoryPath({ ...filters, q: "a..b *.ts" });
    expect(allowed("GET", path)).toBe(true);
    expect(new URLSearchParams(path.split("?")[1]).get("q")).toBe("a..b *.ts");
  });

  it("builds the listing's query from the filters", () => {
    expect(memoryPath({ project: "", scope: "", type: "", q: "", all: false })).toBe(
      "/api/memory",
    );
    expect(
      memoryPath({ project: "my-app", scope: "private", type: "fact", q: "a b&c", all: true }),
    ).toBe("/api/memory?project=my-app&scope=private&type=fact&q=a+b%26c&all=1");
  });

  it("reads only a body with a list of entries", () => {
    expect(asEntries(null)).toBeNull();
    expect(asEntries({ entries: "x" })).toBeNull();
    expect(asEntries({ entries: [entry("a")] })).toHaveLength(1);
  });
});

describe("MemoryPanel", () => {
  it("lists the user memory as cards, with their flags", async () => {
    render(<MemoryPanel />);
    const fonts = await screen.findByRole("article", { name: "fonts are inter" });
    expect(within(fonts).getByText("The body of fonts-are-inter.")).toBeTruthy();
    expect(within(fonts).getByText("Stale")).toBeTruthy();
    expect(within(fonts).getByText(/all fonts should be like this/)).toBeTruthy();
    const tabs = screen.getByRole("article", { name: "tabs not spaces" });
    expect(within(tabs).getByText("Conflict")).toBeTruthy();
    expect(gets()).toEqual(["/api/memory"]);
  });

  it("reads again with the project and filters chosen", async () => {
    const user = userEvent.setup();
    render(<MemoryPanel />);
    await screen.findByRole("article", { name: "fonts are inter" });
    // The project list comes from the live state.
    await screen.findByRole("option", { name: "my-app" });
    await user.selectOptions(screen.getByLabelText("Project"), "my-app");
    await user.selectOptions(screen.getByLabelText("Scope"), "private");
    await user.selectOptions(screen.getByLabelText("Type"), "fact");
    await user.click(screen.getByLabelText("Show inactive"));
    await user.type(screen.getByLabelText("Search"), "inter");
    await vi.waitFor(() =>
      expect(gets().at(-1)).toBe(
        "/api/memory?project=my-app&scope=private&type=fact&q=inter&all=1",
      ),
    );
  });

  it("offers project and private scopes only with a project", async () => {
    const user = userEvent.setup();
    render(<MemoryPanel />);
    await screen.findByRole("option", { name: "my-app" });
    const scope = screen.getByLabelText("Scope") as HTMLSelectElement;
    expect([...scope.options].map((option) => option.value)).toEqual(["", "user"]);
    await user.selectOptions(screen.getByLabelText("Project"), "my-app");
    expect([...scope.options].map((option) => option.value)).toEqual([
      "",
      "user",
      "project",
      "learned",
      "private",
    ]);
    await user.selectOptions(scope, "private");
    await user.selectOptions(screen.getByLabelText("Project"), "");
    expect(scope.value).toBe("");
  });

  it("edits an entry", async () => {
    const user = userEvent.setup();
    render(<MemoryPanel />);
    const card = await screen.findByRole("article", { name: "fonts are inter" });
    await user.click(within(card).getByRole("button", { name: "Edit" }));
    const title = within(card).getByLabelText("Title");
    await user.clear(title);
    await user.type(title, "Fonts are Inter");
    await user.type(within(card).getByLabelText("Paths"), "apps/web/**");
    await user.type(within(card).getByLabelText("Expires"), "2027-03-01");
    entries = [entry("fonts-are-inter", { title: "Fonts are Inter" })];
    await user.click(within(card).getByRole("button", { name: "Save" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/memory/edit", {
      project: null,
      scope: "user",
      id: "fonts-are-inter",
      changes: {
        title: "Fonts are Inter",
        type: "preference",
        body: "The body of fonts-are-inter.",
        paths: "apps/web/**",
        expires: "2027-03-01",
      },
    });
    expect(await screen.findByRole("article", { name: "Fonts are Inter" })).toBeTruthy();
  });

  it("shows agentd's refusal of an edit and keeps the form", async () => {
    const user = userEvent.setup();
    call.mockImplementation(async (method: string) => {
      if (method === "GET") return { entries };
      throw new Error("the body looks like it holds a secret");
    });
    render(<MemoryPanel />);
    const card = await screen.findByRole("article", { name: "fonts are inter" });
    await user.click(within(card).getByRole("button", { name: "Edit" }));
    await user.click(within(card).getByRole("button", { name: "Save" }));
    expect((await within(card).findByRole("alert")).textContent).toMatch(/secret/);
    expect(within(card).getByLabelText("Title")).toBeTruthy();
  });

  it("marks an entry still valid", async () => {
    const user = userEvent.setup();
    render(<MemoryPanel />);
    const card = await screen.findByRole("article", { name: "fonts are inter" });
    await user.click(within(card).getByRole("button", { name: "Still valid" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/memory/validate", {
      project: null,
      scope: "user",
      id: "fonts-are-inter",
    });
    await vi.waitFor(() => expect(gets()).toHaveLength(2));
  });

  it("deletes an entry only after a confirmation", async () => {
    const user = userEvent.setup();
    render(<MemoryPanel />);
    const card = await screen.findByRole("article", { name: "fonts are inter" });
    await user.click(within(card).getByRole("button", { name: "Delete" }));
    await user.click(within(card).getByRole("button", { name: "Keep" }));
    expect(call).not.toHaveBeenCalledWith("POST", "/api/memory/delete", expect.anything());
    await user.click(within(card).getByRole("button", { name: "Delete" }));
    entries = entries.slice(1);
    await user.click(within(card).getByRole("button", { name: "Delete for good" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/memory/delete", {
      project: null,
      scope: "user",
      id: "fonts-are-inter",
    });
    await vi.waitFor(() =>
      expect(screen.queryByRole("article", { name: "fonts are inter" })).toBeNull(),
    );
  });

  it("names the project of a project entry's writes", async () => {
    const user = userEvent.setup();
    render(<MemoryPanel />);
    await screen.findByRole("option", { name: "my-app" });
    await user.selectOptions(screen.getByLabelText("Project"), "my-app");
    const card = await screen.findByRole("article", { name: "tabs not spaces" });
    await user.click(within(card).getByRole("button", { name: "Still valid" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/memory/validate", {
      project: "my-app",
      scope: "project",
      id: "tabs-not-spaces",
    });
  });

  it("marks an inactive entry", async () => {
    entries = [
      entry("old-rule", {
        active: false,
        status: "superseded",
        superseded_by: "general.md#new-rule",
      }),
    ];
    render(<MemoryPanel />);
    const card = await screen.findByRole("article", { name: "old rule" });
    expect(within(card).getByText("Superseded by general.md#new-rule")).toBeTruthy();
  });

  it("says when there is nothing, and when the listing fails", async () => {
    entries = [];
    render(<MemoryPanel />);
    expect(await screen.findByText("No memory entries.")).toBeTruthy();
    cleanup();
    call.mockRejectedValue(new Error("agentd is not reachable"));
    render(<MemoryPanel />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/not reachable/);
  });
});
