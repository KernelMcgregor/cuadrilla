// @vitest-environment jsdom
// The script the app adds to a diagram's page: it says which part is picked, and picks, leaves out and
// colours what the app asks for.

import { beforeEach, expect, it, vi } from "vitest";

import { dressed } from "../src/main/diagrams";

const PAGE = `<div class="diagram-container"><svg>
<rect data-composition-frame-label="web"/><rect data-composition-frame-label="api"/>
<g data-graph-role="automatic-crossover" id="crossing"><path data-edge-from="client" data-edge-to="orders"/></g>
<g id="label" data-edge-from="orders" data-edge-to="db"/>
<g data-node-id="client"/><g data-node-id="orders"/><g data-node-id="db"/>
</svg></div>`;

const node = (id: string) => document.querySelector<SVGElement>(`[data-node-id="${id}"]`)!;
const hidden = () =>
  [...document.querySelectorAll("[data-app-hidden]")].map(
    (each) => each.id || each.getAttribute("data-node-id") || each.getAttribute("data-composition-frame-label"),
  );
const ask = (data: unknown, source: Window | null = window) =>
  window.dispatchEvent(new MessageEvent("message", { data, source }));

let told: unknown[];

beforeEach(() => {
  document.body.innerHTML = PAGE;
  // As the program's page: a click picks the part, or lets go of the picked one.
  for (const each of document.querySelectorAll("[data-node-id]")) {
    each.setAttribute("aria-pressed", "false");
    each.addEventListener("click", () => {
      const was = each.getAttribute("aria-pressed") === "true";
      for (const other of document.querySelectorAll("[data-node-id]")) other.setAttribute("aria-pressed", "false");
      each.setAttribute("aria-pressed", String(!was));
    });
  }
  told = [];
  vi.spyOn(window, "postMessage").mockImplementation((data: unknown) => void told.push(data));
  const scripts = [...dressed("<head></head>").matchAll(/<script>([\s\S]*?)<\/script>/g)];
  new Function(scripts[scripts.length - 1][1])();
  document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
});

it("says that it is ready, and which part is picked", async () => {
  expect(told).toEqual([{ diagramReady: true }]);
  node("client").dispatchEvent(new MouseEvent("click"));
  await vi.waitFor(() => expect(told.at(-1)).toEqual({ diagramPart: "client" }));
  node("client").dispatchEvent(new MouseEvent("click"));
  await vi.waitFor(() => expect(told.at(-1)).toEqual({ diagramPart: null }));
});

it("picks what it is asked to, once, and lets go of it", () => {
  ask({ diagramPick: "orders" });
  ask({ diagramPick: "orders" });
  expect(node("orders").getAttribute("aria-pressed")).toBe("true");
  ask({ diagramPick: null });
  expect(node("orders").getAttribute("aria-pressed")).toBe("false");
  ask({ diagramPick: "gone" });
});

it("leaves out parts and frames with their links, and brings them back", () => {
  ask({ diagramLeaves: { parts: ["orders", "db"], frames: ["api"] }, diagramTones: { web: "teal" } });
  expect(hidden()).toEqual(["api", "crossing", "label", "orders", "db"]);
  const web = document.querySelector<SVGElement>('[data-composition-frame-label="web"]')!;
  expect(web.style.getPropertyValue("--cloud-stroke")).toBe("teal");
  ask({ diagramLeaves: { parts: [], frames: [] } });
  expect(hidden()).toEqual([]);
});

it("listens to the app only", () => {
  ask({ diagramPick: "orders" }, null);
  expect(node("orders").getAttribute("aria-pressed")).toBe("false");
});
