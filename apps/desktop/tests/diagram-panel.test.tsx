// @vitest-environment jsdom
// The Diagram tab and the Map view: what is drawn, what is said beside it, and what a page may ask.

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { noteChats } from "../src/renderer/chats/open";
import { askDiagram } from "../src/renderer/diagram/asked";
import { DiagramPanel } from "../src/renderer/diagram/DiagramPanel";
import type { Diagram } from "../src/renderer/diagram/diagrams";
import { MapView } from "../src/renderer/diagram/MapView";
import { writingPlan } from "../src/renderer/plan/selection";
import { selectAgent } from "../src/renderer/session/selection";
import type { LiveState } from "../src/renderer/tasks/state";
import { fakeDiagram } from "./fixtures/diagram";
import { agent, live } from "./fixtures/live";
import { inChat } from "./fixtures/openChat";

const drawn = (name: string, title: string, at: string, over: Partial<Diagram> = {}): Diagram => ({
  name,
  title,
  file: `.agents/tasks/lead-1a2b/${name}.json`,
  drawn_at: at,
  parts: [
    { id: "a", label: "CSV export", sublabel: "app/csv.py", detail: "streams rows", change: "added", group: "api" },
    { id: "b", label: "Stripe", sublabel: null, detail: null, change: "unchanged", group: null },
  ],
  links: [],
  ...over,
});
const PLAN = drawn("plan", "The plan", "2026-01-01");
const DELTA = drawn("delta", "The delta", "2026-01-02");
const CHAT = { kind: "chat", owner: "lead-1a2b", name: "delta" };

let diagrams: Diagram[];
let state: LiveState;
let diagram: ReturnType<typeof fakeDiagram>;
const call = vi.fn(async (method: string, _path: string, _body?: unknown): Promise<unknown> =>
  method === "GET" ? { diagrams } : {},
);

beforeEach(() => {
  diagrams = [DELTA, PLAN];
  state = live([agent("lead-1a2b", { name: "lead", role: "lead" })]);
  diagram = fakeDiagram();
  call.mockClear();
  window.openfleet = {
    service: { status: async () => ({ state: "running" }), onStatus: () => () => {} },
    agentd: { call, current: async () => state, onState: () => () => {} },
    diagram,
  } as unknown as typeof window.openfleet;
  noteChats("my-app", []);
  selectAgent("lead-1a2b");
});
afterEach(() => {
  cleanup();
  writingPlan(8, false);
  vi.restoreAllMocks();
});

const show = async () => {
  render(inChat(<DiagramPanel />));
  return screen.findByTitle<HTMLIFrameElement>("The delta");
};

it("opens on the diagram that another view asks for, before it shows and while it does", async () => {
  askDiagram("lead-1a2b", "plan");
  render(inChat(<DiagramPanel />));
  expect(await screen.findByTitle("The plan")).toBeTruthy();
  act(() => askDiagram("lead-other", "plan"));
  act(() => askDiagram("lead-1a2b", "delta"));
  expect(await screen.findByTitle("The delta")).toBeTruthy();
});

it("shows the diagram drawn last in a frame that only runs its scripts", async () => {
  const frame = await show();
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.src).toMatch(/^diagram:\/\/page\/chat\/lead-1a2b\/delta\?embed=1&theme=light/);
  expect(diagram.prepare).toHaveBeenCalledWith(CHAT);
  const changed = screen.getByRole("complementary", { name: "Changed" });
  expect(within(changed).getAllByRole("listitem").map((each) => each.textContent)).toEqual([
    "CSV exportapi · streams rows",
  ]);
  expect(changed.textContent).toContain(".agents/tasks/lead-1a2b/delta.json");

  await userEvent.click(screen.getByRole("button", { name: "Plan" }));
  expect(await screen.findByTitle("The plan")).toBeTruthy();
  expect(screen.getByRole("complementary", { name: "Planned" })).toBeTruthy();
});

it("offers what changed before it is drawn, and says that it isn't", async () => {
  diagrams = [PLAN];
  render(inChat(<DiagramPanel />));
  await screen.findByTitle("The plan");
  await userEvent.click(screen.getByRole("button", { name: "What changed" }));
  expect(screen.getByText("What changed isn’t drawn yet.")).toBeTruthy();
  expect(screen.queryByTitle("The plan")).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Open in browser" }).disabled).toBe(true);
  await userEvent.click(screen.getByRole("button", { name: "Plan" }));
  expect(await screen.findByTitle("The plan")).toBeTruthy();
});

it("says so when there is none, or when they can't be read", async () => {
  diagrams = [];
  render(inChat(<DiagramPanel />));
  expect(await screen.findByText("No diagram yet.")).toBeTruthy();
  cleanup();
  call.mockRejectedValueOnce(new Error("The service can't be reached."));
  render(inChat(<DiagramPanel />));
  expect((await screen.findByRole("alert")).textContent).toContain("The service can't be reached.");
});

it("says why a page can't be shown, and tries again", async () => {
  diagram.prepare.mockRejectedValueOnce(new Error("Turn on Diagrams"));
  render(inChat(<DiagramPanel />));
  expect((await screen.findByRole("alert")).textContent).toContain("Turn on Diagrams");
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByTitle("The delta")).toBeTruthy();
});

it("asks before a link of the page opens in the browser", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const frame = await show();
  const tell = (data: unknown, source: Window | null) =>
    act(() => void window.dispatchEvent(new MessageEvent("message", { data, source })));

  tell({ diagramLink: "https://example.com/a" }, window);
  tell({ diagramLink: "file:///etc/hosts" }, frame.contentWindow);
  expect(screen.queryByRole("dialog")).toBeNull();

  tell({ diagramLink: "https://example.com/a" }, frame.contentWindow);
  const asked = screen.getByRole("dialog", { name: "Open this link in your browser?" });
  expect(asked.textContent).toContain("https://example.com/a");
  expect(open).not.toHaveBeenCalled();
  await userEvent.click(within(asked).getByRole("button", { name: "Open" }));
  expect(open).toHaveBeenCalledWith("https://example.com/a", "_blank", "noopener,noreferrer");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("exports it, opens it in the browser, and says what failed", async () => {
  await show();
  await userEvent.click(screen.getByRole("button", { name: /^Export/ }));
  await userEvent.click(screen.getByRole("menuitem", { name: "PDF" }));
  expect(diagram.export).toHaveBeenCalledWith(CHAT, "pdf", "The delta", false);

  diagram.open.mockRejectedValueOnce(new Error("No browser."));
  await userEvent.click(screen.getByRole("button", { name: "Open in browser" }));
  expect((await screen.findByRole("alert")).textContent).toBe("No browser.");
});

it("approves the plan that waits, but not over what you wrote on it", async () => {
  state = live([agent("lead-1a2b", { name: "lead", role: "lead" })], {
    decisions: [{ id: 8, agent_id: "lead-1a2b", question: "The plan", kind: "plan" }],
  });
  writingPlan(8, true);
  await show();
  const approve = await screen.findByRole("button", { name: "Approve the plan" });
  const answers = () => call.mock.calls.filter(([method]) => method === "POST");
  await userEvent.click(approve);
  expect(answers()).toEqual([]);

  writingPlan(8, false);
  await userEvent.click(approve);
  expect(answers()).toEqual([["POST", "/api/decisions/8/answer", { answer: "Approve" }]]);
});

it("shows the map a view at a time, and says how to get one", async () => {
  const [project] = state.projects;
  state = { ...state, projects: [{ ...project, map: "2026-01-01" }] };
  diagrams = [drawn("architecture", "Architecture", "2026-01-01"), drawn("data", "Data: invoices", "2026-01-01")];
  render(<MapView onStartChat={() => {}} />);
  expect((await screen.findByTitle<HTMLIFrameElement>("Architecture")).src).toContain("/map/my-app/architecture");
  await userEvent.click(screen.getByRole("button", { name: "Data: invoices" }));
  await waitFor(() => expect(diagram.prepare).toHaveBeenLastCalledWith({ kind: "map", owner: "my-app", name: "data" }));

  cleanup();
  diagrams = [];
  const start = vi.fn();
  render(<MapView onStartChat={start} />);
  expect(await screen.findByText(/No map yet/)).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "New chat" }));
  expect(start).toHaveBeenCalled();
});
