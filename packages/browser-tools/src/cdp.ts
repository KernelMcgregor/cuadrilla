// A page as the tools drive it: the Chrome DevTools Protocol of one tab, whatever carries it (in
// the app, `webContents.debugger`), the console and dialog it has seen, and the ways to find an
// element on it.

/** One tab's CDP connection. `on` gets every event; it returns a function that stops it. */
export interface Cdp {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  on(listener: (method: string, params: Record<string, unknown>) => void): () => void;
}

export interface ConsoleEntry {
  level: string;
  text: string;
}

export interface Dialog {
  type: string;
  message: string;
  defaultPrompt: string;
}

/** How many console entries a page keeps, the newest. */
export const CONSOLE_LIMIT = 200;

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json =>
  typeof value === "object" && value !== null ? (value as Json) : {};
const asText = (value: unknown): string => (typeof value === "string" ? value : "");

function argText(arg: unknown): string {
  const { value, description, type } = asObject(arg);
  if (typeof value === "string") return value;
  if (value !== undefined) return JSON.stringify(value);
  return asText(description) || asText(type);
}

/** A tab's console and its open dialog, read from CDP events once `enable` has run. */
export class PageState {
  readonly console: ConsoleEntry[] = [];
  dialog: Dialog | null = null;
  private enabled: Promise<void> | null = null;

  constructor(readonly cdp: Cdp) {
    cdp.on((method, params) => this.event(method, params));
  }

  /** Turns on the domains the tools read; once, however often it is called. */
  enable(): Promise<void> {
    this.enabled ??= Promise.all(
      ["Page.enable", "Runtime.enable", "Log.enable", "DOM.enable"].map((m) => this.cdp.send(m)),
    ).then(() => undefined);
    return this.enabled;
  }

  private event(method: string, params: Json): void {
    if (method === "Runtime.consoleAPICalled") {
      const args = Array.isArray(params.args) ? params.args : [];
      this.log(asText(params.type) || "log", args.map(argText).join(" "));
    } else if (method === "Runtime.exceptionThrown") {
      const details = asObject(params.exceptionDetails);
      const exception = asObject(details.exception);
      this.log("exception", asText(exception.description) || asText(details.text));
    } else if (method === "Log.entryAdded") {
      const entry = asObject(params.entry);
      const where = asText(entry.url);
      this.log(asText(entry.level) || "info", asText(entry.text) + (where ? ` (${where})` : ""));
    } else if (method === "Page.javascriptDialogOpening") {
      this.dialog = {
        type: asText(params.type),
        message: asText(params.message),
        defaultPrompt: asText(params.defaultPrompt),
      };
    } else if (method === "Page.javascriptDialogClosed") {
      this.dialog = null;
    }
  }

  private log(level: string, text: string): void {
    this.console.push({ level, text });
    if (this.console.length > CONSOLE_LIMIT) this.console.splice(0, this.console.length - CONSOLE_LIMIT);
  }
}

// The accessibility tree as an outline, one line per node, with the refs the other tools take.

interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  childIds?: string[];
  backendDOMNodeId?: number;
}

// Roles that only group: their children are shown in their place unless they have a name.
const GROUPING = new Set(["generic", "none", "presentation", "InlineTextBox", "LineBreak"]);

/** The page's accessibility tree, indented, `- role "name" [ref=e12]`. At most `limit`
 *  characters; a longer outline ends with a note that it was cut. */
export function outline(nodes: AxNode[], limit = 20_000): string {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const children = new Set(nodes.flatMap((node) => node.childIds ?? []));
  const lines: string[] = [];
  const walk = (node: AxNode, depth: number) => {
    const role = asText(node.role?.value);
    const name = asText(node.name?.value).trim();
    const value = node.value?.value;
    const shown = !node.ignored && role !== "" && !(GROUPING.has(role) && name === "");
    if (shown && role !== "InlineTextBox") {
      let line = `${"  ".repeat(depth)}- ${role}`;
      if (name) line += ` ${JSON.stringify(name)}`;
      if (value !== undefined && value !== "") line += ` value=${JSON.stringify(value)}`;
      if (node.backendDOMNodeId !== undefined) line += ` [ref=e${node.backendDOMNodeId}]`;
      lines.push(line);
    }
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child) walk(child, shown ? depth + 1 : depth);
    }
  };
  for (const root of nodes.filter((node) => !children.has(node.nodeId))) walk(root, 0);
  const text = lines.join("\n");
  return text.length > limit ? `${text.slice(0, limit)}\n… (cut at ${limit} characters)` : text;
}

/** What a tool names an element by: a ref from `read_page`, or a CSS selector. */
export interface Target {
  ref?: string;
  selector?: string;
}

/** The node `target` names, as DOM methods take it: `{ backendNodeId }` or `{ nodeId }`. */
export async function findNode(cdp: Cdp, target: Target): Promise<Json> {
  if (target.ref !== undefined) {
    const match = /^e(\d+)$/.exec(target.ref);
    if (match === null) throw new Error(`not a ref from read_page: ${target.ref}`);
    return { backendNodeId: Number(match[1]) };
  }
  if (target.selector !== undefined) {
    const root = asObject(asObject(await cdp.send("DOM.getDocument", { depth: 0 })).root);
    const found = asObject(
      await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: target.selector }),
    );
    if (typeof found.nodeId !== "number" || found.nodeId === 0) {
      throw new Error(`no element matches ${target.selector}`);
    }
    return { nodeId: found.nodeId };
  }
  throw new Error("name the element: a ref from read_page, or a CSS selector");
}

/** The middle of the node on the screen, after scrolling it into view. */
export async function centre(cdp: Cdp, node: Json): Promise<{ x: number; y: number }> {
  await cdp.send("DOM.scrollIntoViewIfNeeded", node);
  const quads = asObject(await cdp.send("DOM.getContentQuads", node)).quads;
  const quad = Array.isArray(quads) ? quads[0] : undefined;
  if (!Array.isArray(quad) || quad.length !== 8) throw new Error("the element isn't visible");
  const xs = [quad[0], quad[2], quad[4], quad[6]] as number[];
  const ys = [quad[1], quad[3], quad[5], quad[7]] as number[];
  return {
    x: xs.reduce((a, b) => a + b, 0) / 4,
    y: ys.reduce((a, b) => a + b, 0) / 4,
  };
}
