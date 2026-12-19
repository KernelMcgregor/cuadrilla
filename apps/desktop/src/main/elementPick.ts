// Selecting an element of a preview tab to chat about it (#56). Chromium's own inspector draws
// the highlight and reports the element clicked (CDP's `Overlay.setInspectMode`), so nothing is
// injected into the page, and the page can't make up a selection. The element is then described
// by a function run on it in the page: the page answers that, so what it returns is checked and
// trimmed here before it goes anywhere. It reaches the agent as text.

import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Cdp } from "@openfleet/browser-tools";

import type { Rect, Size } from "./previews";

/** The computed styles an element's description carries: those that say how it looks. */
export const STYLES = [
  "display",
  "position",
  "width",
  "height",
  "margin",
  "padding",
  "gap",
  "flex-direction",
  "justify-content",
  "align-items",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "color",
  "background-color",
  "border",
  "border-radius",
] as const;

/** A selected element, as the composer attaches it. */
export interface PickedElement {
  /** The page's URL. */
  url: string;
  tag: string;
  /** A CSS selector that finds it. */
  selector: string;
  text: string;
  /** Its outer HTML, trimmed. */
  html: string;
  styles: Record<string, string>;
  /** Where it is in the page's viewport, in CSS pixels. */
  box: Rect;
  /** `file:line:col` of the code that made it, when the build tells: relative to the worktree
   *  when it is in it. */
  source: string | null;
  /** The React components around it, the nearest first. */
  components: string[];
  /** The path of a PNG of it, as the page showed it; null when none could be taken. */
  screenshot: string | null;
}

export type ElementDescription = Omit<PickedElement, "url" | "screenshot">;

/** How the selected element is highlighted while you point. */
const HIGHLIGHT = {
  showInfo: true,
  contentColor: { r: 111, g: 168, b: 220, a: 0.55 },
  paddingColor: { r: 147, g: 196, b: 125, a: 0.45 },
  marginColor: { r: 246, g: 178, b: 107, a: 0.45 },
};

export interface Inspection {
  /** The backend node id of the element clicked, or null when the inspection was cancelled. */
  picked: Promise<number | null>;
  cancel(): void;
}

/** Puts the page in inspect mode until an element is clicked or the inspection is cancelled
 *  (`cancel`, or the page's own cancel). Either way the page goes back to normal browsing. */
export function inspect(cdp: Cdp): Inspection {
  let settle: (node: number | null) => void = () => {};
  let fail: (error: unknown) => void = () => {};
  const picked = new Promise<number | null>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  let done = false;
  const off = cdp.on((method, params) => {
    if (method === "Overlay.inspectNodeRequested" && typeof params.backendNodeId === "number") {
      finish(params.backendNodeId);
    } else if (method === "Overlay.inspectModeCanceled") {
      finish(null);
    }
  });
  function finish(node: number | null) {
    if (done) return;
    done = true;
    off();
    // The page may be gone already.
    cdp.send("Overlay.setInspectMode", { mode: "none" }).catch(() => {});
    settle(node);
  }
  (async () => {
    const steps: [string, Record<string, unknown>?][] = [
      ["DOM.enable"],
      ["Overlay.enable"],
      ["Overlay.setInspectMode", { mode: "searchForNode", highlightConfig: HIGHLIGHT }],
    ];
    for (const [method, params] of steps) {
      if (done) return;
      await cdp.send(method, params);
    }
    // Cancelled while it was being turned on: off again.
    if (done) await cdp.send("Overlay.setInspectMode", { mode: "none" });
  })().catch((error: unknown) => {
    if (done) return;
    done = true;
    off();
    fail(error);
  });
  return { picked, cancel: () => finish(null) };
}

/** Describes `this`, an element, in its page. It is sent as source and run there, so it uses
 *  nothing from outside itself. */
export function describeElement(this: Element) {
  const element = this;
  const parts = [];
  for (let node: Element | null = element; node !== null; node = node.parentElement) {
    const tag = node.localName;
    if (node.id !== "" && /^[A-Za-z][\w-]*$/.test(node.id)) {
      parts.unshift(`${tag}#${node.id}`);
      break;
    }
    const parent: Element | null = node.parentElement;
    if (parent === null) {
      parts.unshift(tag);
      break;
    }
    const same = Array.from(parent.children).filter((child) => child.localName === tag);
    parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
  }

  // React keeps each element's fiber on it, under a key with a random suffix.
  const components = [];
  let debugSource = null;
  let debugStack = null;
  const key = Object.keys(element).find(
    (name) => name.startsWith("__reactFiber$") || name.startsWith("__reactInternalInstance$"),
  );
  let fiber = key === undefined ? null : (element as unknown as Record<string, any>)[key];
  for (let depth = 0; fiber && depth < 100; depth++, fiber = fiber.return) {
    const source = fiber._debugSource;
    if (debugSource === null && source && typeof source === "object") {
      debugSource = {
        fileName: source.fileName,
        lineNumber: source.lineNumber,
        columnNumber: source.columnNumber,
      };
    }
    // React 19 keeps where its JSX ran instead: an Error, mapped in the app (stackSource.ts).
    const stack = fiber._debugStack && fiber._debugStack.stack;
    if (debugStack === null && typeof stack === "string") debugStack = stack.slice(0, 4000);
    const type = fiber.type;
    if (type && typeof type !== "string") {
      const name =
        type.displayName ||
        type.name ||
        (type.render && (type.render.displayName || type.render.name));
      if (typeof name === "string" && name !== "") components.push(name);
    }
  }

  const computed = getComputedStyle(element);
  const styles: Record<string, string> = {};
  // STYLES, which this can't reach from the page.
  const wanted = [
    "display",
    "position",
    "width",
    "height",
    "margin",
    "padding",
    "gap",
    "flex-direction",
    "justify-content",
    "align-items",
    "font-family",
    "font-size",
    "font-weight",
    "line-height",
    "color",
    "background-color",
    "border",
    "border-radius",
  ];
  for (const name of wanted) styles[name] = computed.getPropertyValue(name);
  const rect = element.getBoundingClientRect();
  const tagged = element.closest("[data-source]");
  const text = (element as HTMLElement).innerText ?? element.textContent ?? "";
  return {
    tag: element.localName,
    selector: parts.join(" > "),
    text: text.replace(/\s+/g, " ").trim().slice(0, 1000),
    html: element.outerHTML.slice(0, 10000),
    styles,
    box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    viewport: { width: innerWidth, height: innerHeight },
    dataSource: tagged === null ? null : tagged.getAttribute("data-source"),
    debugSource,
    debugStack,
    components: components.slice(0, 50),
  };
}

const LIMITS = {
  selector: 500,
  text: 200,
  html: 2_000,
  style: 200,
  source: 300,
  component: 100,
  stack: 4_000,
};
const COMPONENTS = 10;

function trimmed(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

/** `trimmed`, on one line: the message quotes it inline, where a blank line would end the
 *  quote and let the page write prose of its own. */
const oneLine = (value: unknown, limit: number): string =>
  trimmed(typeof value === "string" ? value.replace(/\s+/g, " ").trim() : value, limit);

const number = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** `file:line:col` from data-source, else from React's `_debugSource`; a path in the worktree
 *  made relative to it. */
function sourceOf(raw: Record<string, unknown>, worktree: string): string | null {
  const tagged = oneLine(raw.dataSource, LIMITS.source);
  if (tagged !== "") return tagged;
  const debug = record(raw.debugSource);
  return located(debug.fileName, debug.lineNumber, debug.columnNumber, worktree);
}

/** `file:line:col` (the column when there is one), the file made relative to the worktree when
 *  it is in it; null without a file and a line. */
export function located(
  fileName: unknown,
  line: unknown,
  column: unknown,
  worktree: string,
): string | null {
  const file = oneLine(fileName, LIMITS.source);
  if (file === "" || typeof line !== "number" || !Number.isInteger(line)) return null;
  const root = worktree.endsWith("/") ? worktree : `${worktree}/`;
  const path = file.startsWith(root) ? file.slice(root.length) : file;
  return typeof column === "number" && Number.isInteger(column)
    ? `${path}:${line}:${column}`
    : `${path}:${line}`;
}

/** What `readElement` gives: the element, the page's viewport, and React 19's stack of where
 *  the element was made (from the page: for `stackSource` to read, never to show). */
export interface ReadElement {
  element: ElementDescription;
  viewport: Size;
  stack: string | null;
}

function checked(value: unknown, worktree: string): ReadElement {
  const raw = record(value);
  const box = record(raw.box);
  const viewport = record(raw.viewport);
  const styles: Record<string, string> = {};
  const rawStyles = record(raw.styles);
  for (const name of STYLES) {
    const style = oneLine(rawStyles[name], LIMITS.style);
    if (style !== "") styles[name] = style;
  }
  const components = (Array.isArray(raw.components) ? raw.components : [])
    .map((name) => oneLine(name, LIMITS.component))
    .filter((name) => name !== "")
    .slice(0, COMPONENTS);
  return {
    element: {
      tag: /^[a-z][a-z0-9-]*$/.test(String(raw.tag)) ? String(raw.tag) : "",
      selector: oneLine(raw.selector, LIMITS.selector),
      text: oneLine(raw.text, LIMITS.text),
      html: trimmed(raw.html, LIMITS.html),
      styles,
      box: {
        x: number(box.x),
        y: number(box.y),
        width: Math.max(0, number(box.width)),
        height: Math.max(0, number(box.height)),
      },
      source: sourceOf(raw, worktree),
      components,
    },
    viewport: { width: Math.max(0, number(viewport.width)), height: Math.max(0, number(viewport.height)) },
    stack: typeof raw.debugStack === "string" ? trimmed(raw.debugStack, LIMITS.stack) : null,
  };
}

/** The element `backendNodeId` of the page, described, with the page's viewport. */
export async function readElement(
  cdp: Cdp,
  backendNodeId: number,
  worktree: string,
): Promise<ReadElement> {
  const node = record(await cdp.send("DOM.resolveNode", { backendNodeId }));
  const objectId = record(node.object).objectId;
  if (typeof objectId !== "string") throw new Error("the element is gone");
  try {
    const answer = record(
      await cdp.send("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: describeElement.toString(),
        returnByValue: true,
      }),
    );
    if (answer.exceptionDetails !== undefined) {
      throw new Error("the page couldn't describe the element");
    }
    return checked(record(answer.result).value, worktree);
  } finally {
    cdp.send("Runtime.releaseObject", { objectId }).catch(() => {});
  }
}

/** The part of `box` inside the viewport, in whole pixels; null when none of it is. */
export function visiblePart(box: Rect, viewport: Size): Rect | null {
  const left = Math.max(0, Math.round(box.x));
  const top = Math.max(0, Math.round(box.y));
  const right = Math.min(viewport.width, Math.round(box.x + box.width));
  const bottom = Math.min(viewport.height, Math.round(box.y + box.height));
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** How many screenshots of selected elements are kept. */
export const SELECTIONS_KEPT = 100;

/** Writes a selected element's PNG to `<home>/desktop/selections/`, where the agent reads it,
 *  and drops the oldest beyond `SELECTIONS_KEPT`. Its path. */
export function saveSelection(home: string, png: Uint8Array): string {
  const dir = join(home, "desktop", "selections");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${randomUUID()}.png`);
  writeFileSync(path, png);
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".png"))
    .map((name) => ({ path: join(dir, name), time: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  for (const old of files.slice(SELECTIONS_KEPT)) rmSync(old.path, { force: true });
  return path;
}
