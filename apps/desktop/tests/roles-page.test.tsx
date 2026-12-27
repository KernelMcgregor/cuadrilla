// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { RoleRow } from "../src/renderer/workflows/roles";
import { WorkflowsPanel } from "../src/renderer/workflows/WorkflowsPanel";
import { inventory, skill } from "./fixtures/inventory";
import { agent, live } from "./fixtures/live";

const role = (name: string, fields: Partial<RoleRow> = {}): RoleRow => ({
  name,
  origin: "built-in",
  file: null,
  description: `What ${name} does`,
  instructions: `Be the ${name}.`,
  program: "",
  model: "",
  advisor: "",
  effort: "",
  owns: [],
  tools: [],
  skills: [],
  used_by: [],
  ...fields,
});

const FRONTEND = role("frontend", {
  origin: "repo",
  file: ".agents/roles/frontend.md",
  program: "claude",
  model: "sonnet",
  effort: "medium",
  owns: ["packages/ui/**"],
  used_by: ["default", "spec-build-approve"],
});

let roles: RoleRow[];
let call: ReturnType<typeof vi.fn>;
let save: (body: { name: string; to: "repo" | "user"; fields: object }) => unknown;

beforeEach(() => {
  roles = [FRONTEND, role("lead"), role("spec-writer")];
  save = ({ name, to, fields }) => {
    const saved = { ...role(name), ...fields, origin: to, file: `.agents/roles/${name}.md` };
    roles = [...roles.filter((each) => each.name !== name), saved];
    return { role: saved };
  };
  call = vi.fn(async (_method: string, path: string, body?: never) => {
    if (path.startsWith("/api/workflows")) return { workflows: [], targets: ["repo", "user"] };
    if (path.startsWith("/api/inventory")) {
      return inventory({ skills: [skill(".claude/skills/a11y-review/SKILL.md")] });
    }
    if (path === "/api/roles/save") return save(body!);
    if (path.startsWith("/api/roles")) {
      return { roles, problems: ["broken.md: no frontmatter"], targets: ["repo", "user"] };
    }
    throw new Error(`unexpected ${path}`);
  });
  window.openfleet = {
    service: { status: async () => ({ state: "running" }), onStatus: () => () => {} },
    agentd: {
      watchEvents: () => () => {},
      watchChat: () => () => {},
      call,
      current: async () => live([agent("lead-1a2b")]),
      onState: () => () => {},
    },
  } as unknown as typeof window.openfleet;
});

afterEach(cleanup);

const saves = () => call.mock.calls.filter(([, path]) => path === "/api/roles/save");
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const cards = () => within(screen.getByRole("list", { name: "Roles" })).getAllByRole("button");

async function openRoles() {
  const user = userEvent.setup();
  render(<WorkflowsPanel />);
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith("GET", "/api/workflows?project=my-app", undefined),
  );
  await user.click(screen.getByRole("button", { name: "Roles" }));
  await screen.findByRole("list", { name: "Roles" });
  return user;
}

it("draws a description's Markdown on its card", async () => {
  roles = [role("reviewer", { description: "Reads **every** diff" })];
  await openRoles();
  expect(within(cards()[0]).getByText("every").tagName).toBe("STRONG");
});

it("lists the roles, the lead first and picked, and filters them by source", async () => {
  const user = await openRoles();
  expect(cards().map((card) => card.textContent)).toEqual([
    "leaddefaultWhat lead does",
    "frontendSonnetWhat frontend does",
    "spec writerdefaultWhat spec-writer does",
  ]);
  expect(screen.getByRole("form", { name: "lead" })).toBeTruthy();
  expect(screen.getByText("broken.md: no frontmatter")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "This repo1" }));
  expect(cards()).toHaveLength(1);
  expect(screen.getByRole("form", { name: "frontend" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Mine0" }));
  expect(screen.getByText("Roles you save for all your folders show here.")).toBeTruthy();
});

it("shows a role's setup, files, use and place, and saves an edit in place", async () => {
  const user = await openRoles();
  await user.click(screen.getByRole("button", { name: /^frontend/ }));
  expect((screen.getByLabelText("Agent and model") as HTMLSelectElement).selectedOptions[0].text).toBe("claude · Sonnet");
  expect(field("Files it may change").value).toBe("packages/ui/**");
  expect(
    screen.getByText(
      "Used by: Default, Spec, build, approve · Saved in .agents/roles/frontend.md, so the team gets it with the code.",
    ),
  ).toBeTruthy();
  expect(screen.queryByLabelText("Save to")).toBeNull();
  await user.selectOptions(field("Effort"), "high");
  await user.type(field("Tools and skills"), "Read · skills: a11y-review");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(saves()[0][2]).toEqual({
    project: "my-app",
    to: "repo",
    name: "frontend",
    base: "frontend",
    fields: {
      description: "What frontend does",
      instructions: "Be the frontend.",
      program: "claude",
      model: "sonnet",
      advisor: "",
      effort: "high",
      owns: ["packages/ui/**"],
      tools: ["Read"],
      skills: ["a11y-review"],
    },
  });
});

it("keeps what you wrote over another role and the other page", async () => {
  const user = await openRoles();
  await user.type(field("Instructions"), " More.");
  await user.click(screen.getByRole("button", { name: /^frontend/ }));
  expect(field("Instructions").value).toBe("Be the frontend.");
  await user.click(screen.getByRole("button", { name: /^lead/ }));
  expect(field("Instructions").value).toBe("Be the lead. More.");
});

it("saves a built-in role as a copy, once changed, where you say", async () => {
  const user = await openRoles();
  const button = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(button().disabled).toBe(true);
  await user.type(field("Instructions"), " More.");
  await user.selectOptions(field("Save to"), "Mine");
  await user.click(button());
  expect(saves()[0][2]).toMatchObject({ to: "user", name: "lead", base: "lead" });
});

it("makes a role, shows a refusal at its field, then the saved one", async () => {
  const user = await openRoles();
  await user.click(screen.getByRole("button", { name: "New role" }));
  const saved = save;
  save = () => {
    throw new Error("description: say when to use it");
  };
  await user.type(field("Name"), "docs");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toBe("say when to use it");
  expect(field("When to use it").getAttribute("aria-invalid")).toBe("true");
  save = saved;
  await user.type(field("When to use it"), "Docs");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("form", { name: "docs" })).toBeTruthy();
  expect(saves()[1][2]).toMatchObject({ to: "repo", name: "docs", base: null });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByLabelText("Name")).toBeNull();
});

it("duplicates a role under a free name, and discards it", async () => {
  const user = await openRoles();
  await user.click(screen.getByRole("button", { name: /^frontend/ }));
  await user.click(screen.getByRole("button", { name: "Duplicate" }));
  expect(field("Name").value).toBe("frontend-copy");
  expect(field("Files it may change").value).toBe("packages/ui/**");
  await user.click(screen.getByRole("button", { name: "Discard" }));
  expect(cards()).toHaveLength(3);
  expect(saves()).toHaveLength(0);
});

it("keeps a role being made when you start another", async () => {
  const user = await openRoles();
  await user.click(screen.getByRole("button", { name: "New role" }));
  await user.type(field("Name"), "docs");
  await user.click(screen.getByRole("button", { name: /^frontend/ }));
  await user.click(screen.getByRole("button", { name: "Duplicate" }));
  expect(cards()).toHaveLength(5);
  await user.click(screen.getByRole("button", { name: /^docs/ }));
  expect(field("Name").value).toBe("docs");
});

it("says when the roles cannot be read, and reads them again", async () => {
  const answer = call.getMockImplementation() as (...args: unknown[]) => Promise<object>;
  call.mockImplementation(async (method: string, path: string) => {
    if (path.startsWith("/api/roles")) throw new Error("no answer");
    return answer(method, path);
  });
  const user = userEvent.setup();
  render(<WorkflowsPanel />);
  await user.click(screen.getByRole("button", { name: "Roles" }));
  expect((await screen.findByRole("alert")).textContent).toContain("no answer");
  call.mockImplementation(answer);
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("form", { name: "lead" })).toBeTruthy();
});

it("offers the folder's skills as you type, and takes one with the keyboard or the mouse", async () => {
  const user = await openRoles();
  await user.click(screen.getByRole("button", { name: /^frontend/ }));
  const tools = field("Tools and skills");
  await user.type(tools, "Read, a11");
  await screen.findByRole("option", { name: /a11y-review/ });
  await user.keyboard("{ArrowDown}{Enter}");
  expect(tools.value).toBe("Read · skills: a11y-review");
  expect(saves()).toHaveLength(0);
  expect(screen.queryByRole("listbox")).toBeNull();
  await user.clear(tools);
  await user.type(tools, "skills: ");
  await user.click(screen.getByRole("option", { name: /a11y-review/ }));
  expect(tools.value).toBe("skills: a11y-review");
});
