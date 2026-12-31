// Exports a diagram to a file: its page opens in a hidden window with a session of its own, which
// reaches no network, and saves the PNG with its own export. It has none for PDF, so that is the page
// printed, on one sheet of its size. Needs Electron; what it serves is diagrams.ts's.

import { writeFile } from "node:fs/promises";

import { BrowserWindow, session, type Session } from "electron";

import { DIAGRAM_SCHEME, servePage, type DiagramDeps, type DiagramFormat } from "./diagrams";

const EXPORT_MS = 30_000;
const PX_PER_INCH = 96;
/** Around the drawing on its sheet, in pixels. */
const MARGIN = 24;
/** The largest drawing to print, in pixels: the size is what the page says. */
const LARGEST = 19_000;

let prepared: Session | null = null;
/** One at a time: a download is the session's, not a window's. */
let last: Promise<unknown> = Promise.resolve();

function exportSession(deps: DiagramDeps): Session {
  if (prepared !== null) return prepared;
  const ses = session.fromPartition("diagram-export");
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.webRequest.onBeforeRequest(({ url }, callback) =>
    callback({ cancel: !/^(diagram|blob|data):/.test(url) }),
  );
  ses.protocol.handle(DIAGRAM_SCHEME, ({ url }) => servePage(url, deps, false));
  return (prepared = ses);
}

/** Writes the page at `address` to `target`. */
export function exportDiagram(
  address: string,
  format: DiagramFormat,
  target: string,
  deps: DiagramDeps,
): Promise<void> {
  const run = last.then(() => write(address, format, target, deps));
  last = run.catch(() => {});
  return run;
}

async function write(address: string, format: DiagramFormat, target: string, deps: DiagramDeps) {
  const ses = exportSession(deps);
  // Outside the frame's sandbox, which would refuse the page its download, so there is nothing here for
  // it to reach: no preload, so no way to the app or the service; a session of its own, with no network,
  // permission or cookie; no other window. The scripts run in it below only read its size and click its
  // button, and what they return is used as numbers or as a yes.
  const window = new BrowserWindow({
    show: false,
    width: 1200,
    height: 900,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_done, fail) => {
    timer = setTimeout(() => fail(new Error("The export took too long. Try again.")), EXPORT_MS);
  });
  try {
    await Promise.race([
      late,
      window.loadURL(address).then(() => (format === "png" ? png(window, ses, target) : pdf(window, target))),
    ]);
  } finally {
    clearTimeout(timer);
    ses.removeAllListeners("will-download");
    window.destroy();
  }
}

/** The page's own export, which it offers as a download. What is in the picture is up to the page, as it
 *  is on screen; where it is saved is up to you. */
function png(window: BrowserWindow, ses: Session, target: string): Promise<void> {
  return new Promise((done, fail) => {
    ses.once("will-download", (event, item) => {
      if (item.getMimeType() !== "image/png") {
        event.preventDefault();
        return fail(new Error("This diagram has no picture to export."));
      }
      item.setSavePath(target);
      item.once("done", (_event, state) =>
        state === "completed" ? done() : fail(new Error("The picture could not be saved.")),
      );
    });
    window.webContents
      .executeJavaScript(
        `(() => { const save = document.querySelector('button[data-format="png"]'); save?.click(); return save !== null; })()`,
      )
      .then((offered) => offered || fail(new Error("This diagram has no picture to export.")), fail);
  });
}

async function pdf(window: BrowserWindow, target: string): Promise<void> {
  const size = (await window.webContents.executeJavaScript(
    `(() => { const box = document.querySelector(".diagram-container svg")?.viewBox?.baseVal; return box ? [box.width, box.height] : null; })()`,
  )) as [number, number] | null;
  if (size === null) throw new Error("This diagram has nothing to print.");
  if (!size.every((px) => typeof px === "number" && px > 0 && px < LARGEST)) {
    throw new Error("This diagram has no size to print at.");
  }
  const [width, height] = size.map((px) => (px + 2 * MARGIN) / PX_PER_INCH);
  await window.webContents.insertCSS(`
    @page { margin: 0; }
    html { --canvas-dot: transparent !important; --grid: transparent !important; }
    html, body { margin: 0 !important; padding: 0 !important; min-height: 0 !important; background: #fff !important; }
    body * { visibility: hidden; }
    .diagram-container, .diagram-container svg, .diagram-container svg * { visibility: visible; }
    .diagram-container { position: fixed !important; inset: ${MARGIN}px !important; padding: 0 !important; border: 0 !important; background: none !important; box-shadow: none !important; }
    .diagram-container > svg { width: 100% !important; height: 100% !important; }
  `);
  const sheet = await window.webContents.printToPDF({
    printBackground: true,
    pageSize: { width, height },
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    pageRanges: "1",
  });
  await writeFile(target, sheet);
}
