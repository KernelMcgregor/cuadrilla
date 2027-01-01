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
  call.mockReset();
  call.mockImplementation(async (method) => (method === "GET" ? { diagrams } : {}));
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

const REPOS = [
  { name: "api", branch: "develop", commit: "7a1c2e0ff", behind: 2 },
  { name: "web", branch: "develop", commit: "1b2c3d4ff", behind: 0 },
];
const ARCHITECTURE = drawn("architecture", "Architecture", "2026-01-01", {
  parts: [
    { id: "client", kind: "frontend", label: "API client", sublabel: null, detail: null, change: null, group: "web", source: "web/client.ts", chats: [] },
    {
      id: "orders", kind: "backend", label: "Orders router", sublabel: null, detail: "Takes the orders.", change: null, group: "api", source: "api/orders.py",
      chats: [{ id: "lead-1a2b", title: "Refunds", state: "done", merged: true }],
    },
    { id: "db", kind: "database", label: "Postgres", sublabel: "orders", detail: null, change: null, group: "api", source: null, chats: [] },
  ],
  links: [
    { from: "API client", to: "Orders router", from_id: "client", to_id: "orders", from_group: "web", to_group: "api", label: "GET /orders", detail: null, change: null },
    { from: "Orders router", to: "Postgres", from_id: "orders", to_id: "db", from_group: "api", to_group: "api", label: null, detail: null, change: null },
  ],
});

/** The Map view on a map, or on none. */
function showMap(over: object = {}) {
  const map = { diagrams, repos: REPOS, known: true, stale: true, chat: null, drawing: false, problem: null, ...over };
  call.mockImplementation(async (method) => (method === "GET" ? map : { chat: "lead-1a2b" }));
  const actions = { onAsk: vi.fn(), onOpen: vi.fn(), onOpenSettings: vi.fn() };
  render(<MapView {...actions} />);
  return actions;
}

it("shows the map a view at a time, the parts first", async () => {
  diagrams = [drawn("a-request", "Request", "2026-01-01"), ARCHITECTURE];
  showMap();
  expect((await screen.findByTitle<HTMLIFrameElement>("Architecture")).src).toContain("/map/my-app/architecture");
  await userEvent.click(screen.getByRole("button", { name: "Request" }));
  await waitFor(() => expect(diagram.prepare).toHaveBeenLastCalledWith({ kind: "map", owner: "my-app", name: "a-request" }));
});

it("has the map drawn by a chat, once Diagrams is on", async () => {
  diagrams = [];
  showMap();
  await userEvent.click(await screen.findByRole("button", { name: "Draw the map" }));
  expect(call).toHaveBeenCalledWith("POST", "/api/projects/my-app/map", {});

  cleanup();
  const { onOpenSettings } = showMap({ problem: "Turn on Diagrams" });
  expect(await screen.findByText(/Turn on Diagrams/)).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Open Settings" }));
  expect(onOpenSettings).toHaveBeenCalled();

  cleanup();
  const { onOpen } = showMap({ chat: "lead-1a2b", drawing: true });
  await userEvent.click(await screen.findByRole("button", { name: "Open the chat" }));
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: "chat", id: "lead-1a2b" }));
});

it("says how far behind it is, and draws it again", async () => {
  diagrams = [ARCHITECTURE];
  showMap();
  expect(await screen.findByText("2 commits behind develop")).toBeTruthy();
  expect(screen.getByRole("complementary", { name: "Map views" }).textContent).toContain("api develop 7a1c2e0, web develop 1b2c3d4");
  call.mockRejectedValueOnce(new Error("The budget is spent."));
  await userEvent.click(screen.getByRole("button", { name: "Redraw" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The budget is spent.");

  cleanup();
  showMap({ stale: false });
  await screen.findByTitle("Architecture");
  expect(screen.queryByRole("button", { name: "Redraw" })).toBeNull();
});

it("shows the part picked in the page or by its name, and where it leads", async () => {
  diagrams = [ARCHITECTURE];
  const { onAsk, onOpen } = showMap();
  const frame = await screen.findByTitle<HTMLIFrameElement>("Architecture");
  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  const say = (data: unknown) =>
    act(() => void window.dispatchEvent(new MessageEvent("message", { data, source: frame.contentWindow })));

  say({ diagramPart: "orders" });
  const part = screen.getByRole("complementary", { name: "Orders router" });
  expect(part.textContent).toContain("Takes the orders.");
  expect(within(part).getByRole("list", { name: "Called by" }).textContent).toBe("webAPI client · GET /orders");
  expect(within(part).getByRole("list", { name: "Calls" }).textContent).toBe("Postgres");
  expect(post).not.toHaveBeenCalled(); // the page knows

  await userEvent.click(within(part).getByRole("button", { name: /Refunds.*merged/ }));
  expect(onOpen).toHaveBeenLastCalledWith({ kind: "chat", id: "lead-1a2b", title: "Refunds" });
  await userEvent.click(within(part).getByRole("button", { name: "Open the file" }));
  expect(onOpen).toHaveBeenLastCalledWith({ kind: "file", path: "api/orders.py" });
  await userEvent.click(within(part).getByRole("button", { name: "Ask about it" }));
  expect(onAsk).toHaveBeenCalledWith("About Orders router (`api/orders.py`): ");

  await userEvent.click(screen.getByRole("button", { name: "Find a part" }));
  await userEvent.click(screen.getByRole("menuitem", { name: /Postgres/ }));
  expect(post).toHaveBeenLastCalledWith({ diagramPick: "db" }, "*");
  expect(within(screen.getByRole("complementary", { name: "Postgres" })).queryByRole("button", { name: "Open the file" })).toBeNull();
  say({ diagramPart: null });
  expect(screen.queryByRole("complementary", { name: "Postgres" })).toBeNull();
});

it("leaves out the repositories that aren't ticked", async () => {
  diagrams = [ARCHITECTURE];
  showMap();
  const frame = await screen.findByTitle<HTMLIFrameElement>("Architecture");
  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  await userEvent.click(screen.getByRole("checkbox", { name: /api/ }));
  expect(post).toHaveBeenLastCalledWith(
    expect.objectContaining({ diagramLeaves: { parts: ["orders", "db"], frames: ["api"] } }),
    "*",
  );
  post.mockClear();
  act(() => void window.dispatchEvent(new MessageEvent("message", { data: { diagramReady: true }, source: frame.contentWindow })));
  expect(post.mock.calls[0][0]).toMatchObject({ diagramLeaves: { frames: ["api"] }, diagramPick: null });
});

it("says of a map written by hand that its age isn't known", async () => {
  diagrams = [ARCHITECTURE];
  showMap({ known: false, stale: false });
  expect(await screen.findByText(/Written by hand/)).toBeTruthy();
});
