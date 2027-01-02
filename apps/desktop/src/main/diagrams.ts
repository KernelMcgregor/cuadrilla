// The pages of diagrams, for the frame that shows one (renderer/diagram/DiagramFrame.tsx) and the
// hidden window that exports one (diagramExport.ts). A page is made from a description that an agent
// or a repository wrote, so it is given to the frame with a policy of its own: its scripts run in an
// origin of nobody's, it can fetch nothing, open nothing and lead nowhere. A link in it is told to the
// app, which asks before the browser opens it.
//
// The frame's address names a chat or a project and the diagram; the service says which file that is.
// No path ever comes from the renderer. Without Electron, so the tests load it.

export const DIAGRAM_SCHEME = "diagram";

export const KINDS = ["chat", "map"] as const;

/** A chat's diagram (`owner`: its lead's id), or a view of a project's map (`owner`: its name). */
export interface DiagramRef {
  kind: (typeof KINDS)[number];
  owner: string;
  name: string;
}

export interface DiagramDeps {
  /** The file of the page, from the service, which draws a map's first. */
  page(ref: DiagramRef): Promise<string>;
  read(path: string): Promise<string>;
}

const isPart = (value: unknown): value is string => typeof value === "string" && value !== "";

export function asDiagramRef(value: unknown): DiagramRef {
  const { kind, owner, name } = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const known = KINDS.find((each) => each === kind);
  if (known === undefined || !isPart(owner) || !isPart(name)) throw new Error("Not a diagram.");
  return { kind: known, owner, name };
}

/** The diagram of an address, `diagram://page/<kind>/<owner>/<name>`. */
export function refOfAddress(address: string): DiagramRef {
  const url = new URL(address);
  const [kind, owner, name, ...rest] = url.pathname.slice(1).split("/").map(decodeURIComponent);
  if (url.host !== "page" || rest.length > 0) throw new Error("Not a diagram.");
  return asDiagramRef({ kind, owner, name });
}

export const addressOf = ({ kind, owner, name }: DiagramRef): string =>
  `${DIAGRAM_SCHEME}://page/${kind}/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

/** The service's route for the page's file. */
export function pageRoute({ kind, owner, name }: DiagramRef): string {
  const [of, what] = kind === "chat" ? ["agents", "diagrams"] : ["projects", "map"];
  return `/api/${of}/${encodeURIComponent(owner)}/${what}/${encodeURIComponent(name)}`;
}

/** Nothing but what the page holds: no request of any kind leaves it. */
const HOLDS = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "form-action 'none'",
  "base-uri 'none'",
];

/** `shown`: in the app's frame. An export's window runs it in a session with no network, where the
 *  page has to save what it draws, which a sandbox refuses. */
export const policy = (shown: boolean): string =>
  [...(shown ? ["sandbox allow-scripts"] : []), ...HOLDS].join("; ");

/** The page on the app's own surface, in the app's theme, without what the app draws around it: its
 *  dots, its frame and its legend. What a plan leaves as it is keeps its contrast until a part is
 *  picked. */
const LOOK = `<style>
html[data-theme="light"] { --bg: #fbfbfc !important; --text: #18181b !important; --text-muted: #55555f !important; }
html[data-theme="dark"] { --bg: #18181b !important; --text: #ededf0 !important; --text-muted: #a6a6b0 !important; --mask: #141416 !important; }
html { --canvas-dot: transparent !important; --grid: transparent !important; }
body { padding: 0 !important; background: var(--bg) !important; }
.diagram-container { padding: 0 !important; border: 0 !important; background: none !important; box-shadow: none !important; }
svg [data-legend], svg .grid-footer-rule { display: none !important; }
svg:not([data-focus-active]) [data-change-context="subdued"] { opacity: 1 !important; }
svg text[data-node-label] { font-family: Inter, system-ui, sans-serif !important; }
svg [data-node-id][aria-pressed="true"] > rect:not(.c-mask) { stroke: var(--text) !important; stroke-width: 2.5px !important; }
svg[data-focus-active] :is([data-node-id], [data-edge-from]):not([data-focus-match]) { opacity: 0.45 !important; }
[data-app-hidden] { display: none !important; }
</style>`;

/** Tells the app of a link instead of following it. A page that did otherwise would get nowhere: the
 *  sandbox opens no window, and the app's window lets a frame load nothing but a diagram. */
const LINKS = `<script>
for (const kind of ["click", "auxclick"]) addEventListener(kind, (event) => {
  const link = event.target instanceof Element ? event.target.closest("a") : null;
  const to = link && (link.getAttribute("href") || link.getAttributeNS("http://www.w3.org/1999/xlink", "href"));
  if (!to || to.startsWith("#")) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  parent.postMessage({ diagramLink: to }, "*");
}, true);
</script>`;

/** Tells the app which part is picked, and does what it asks of the drawing: pick a part, leave out
 *  some parts and frames with their links, colour the frames (renderer/diagram/DiagramFrame.tsx). */
const PARTS = `<script>
addEventListener("DOMContentLoaded", () => {
  const svg = document.querySelector(".diagram-container svg");
  if (!svg) return;
  const all = (what) => [...svg.querySelectorAll(what)];
  const picked = () => all("[data-node-id]").find((each) => each.getAttribute("aria-pressed") === "true");
  const show = (each, shown) => each.toggleAttribute("data-app-hidden", !shown);
  let told = null;
  new MutationObserver(() => {
    const id = picked()?.dataset.nodeId ?? null;
    if (id !== told) parent.postMessage({ diagramPart: (told = id) }, "*");
  }).observe(svg, { subtree: true, attributes: true, attributeFilter: ["aria-pressed"] });
  addEventListener("message", ({ source, data }) => {
    if (source !== parent || typeof data !== "object" || data === null) return;
    const { diagramPick: pick, diagramLeaves: leaves, diagramTones: tones } = data;
    if (leaves) {
      for (const each of all("[data-node-id]")) show(each, !leaves.parts.includes(each.dataset.nodeId));
      for (const each of all("[data-edge-from]")) {
        const shown = ![each.dataset.edgeFrom, each.dataset.edgeTo].some((end) => leaves.parts.includes(end));
        show(each.closest('[data-graph-role="automatic-crossover"]') ?? each, shown);
      }
      for (const each of all("[data-composition-frame-label]")) show(each, !leaves.frames.includes(each.dataset.compositionFrameLabel));
    }
    if (tones) for (const each of all("[data-composition-frame-label]")) {
      const tone = tones[each.dataset.compositionFrameLabel];
      if (tone) each.style.setProperty("--cloud-stroke", tone);
    }
    if (pick !== undefined) {
      const now = picked();
      const wanted = all("[data-node-id]").find((each) => each.dataset.nodeId === pick);
      if (wanted !== now) (wanted ?? now)?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
  });
  parent.postMessage({ diagramReady: true }, "*");
});
</script>`;

/** The page with the app's look, links and parts; as it is when it has no head to put them in. */
export const dressed = (html: string): string =>
  html.replace(/<head(\s[^>]*)?>/i, (head) => `${head}${LOOK}${LINKS}${PARTS}`);

/** What the scheme answers for `address`. */
export async function servePage(
  address: string,
  deps: DiagramDeps,
  shown: boolean,
): Promise<Response> {
  const headers = {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": policy(shown),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  try {
    const html = await deps.read(await deps.page(refOfAddress(address)));
    return new Response(shown ? dressed(html) : html, { headers });
  } catch {
    // The view asked for the page before it showed the frame, and says why there is none.
    return new Response("", { status: 404, headers });
  }
}

/** Whether a frame in the app's window may go there. */
export const isDiagramAddress = (address: string): boolean =>
  address.startsWith(`${DIAGRAM_SCHEME}://page/`);

export const FORMATS = ["png", "pdf"] as const;
export type DiagramFormat = (typeof FORMATS)[number];

/** A file's name from the diagram's title, which may hold anything. */
export function exportName(title: string, format: DiagramFormat): string {
  const name = title.replace(/[\p{Cc}/\\:*?"<>|]+/gu, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "");
  return `${name.slice(0, 80).trim() || "diagram"}.${format}`;
}
