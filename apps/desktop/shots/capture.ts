// A shot of the whole window: the page's screenshot, with the views laid over it (a preview
// tab's page is a WebContentsView of its own, main/previewViews.ts) pasted in where they are,
// as the window shows them. A page screenshot alone leaves their place blank.
//
// The app's own window is found by its page (`file:`): the main process keeps others, such as
// the offstage one that holds the preview views no window shows.

import { readFileSync, writeFileSync } from "node:fs";

import type { ElectronApplication, Page } from "@playwright/test";

/** Sets the app window's content to the size of the design's images. */
export async function size(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, { width, height }) => {
      const window = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("file:"));
      if (!window) throw new Error("no window shows the app");
      window.setContentSize(width, height);
    },
    { width, height },
  );
}

export async function capture(app: ElectronApplication, page: Page, file: string): Promise<void> {
  await page.screenshot({ path: file, animations: "disabled", caret: "hide" });
  const png = await app.evaluate(async ({ BrowserWindow, nativeImage }, shot) => {
    const window = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("file:"));
    if (!window) throw new Error("no window shows the app");
    const views = window.contentView.children.filter(
      (view): view is Electron.WebContentsView =>
        "webContents" in view && view.getVisible() && view.getBounds().width > 0,
    );
    if (views.length === 0) return null;
    const base = nativeImage.createFromBuffer(Buffer.from(shot, "base64"));
    const { width, height } = base.getSize();
    const scale = width / window.getContentBounds().width;
    const pixels = base.toBitmap();
    for (const view of views) {
      const bounds = view.getBounds();
      const at = {
        x: Math.round(bounds.x * scale),
        y: Math.round(bounds.y * scale),
        width: Math.round(bounds.width * scale),
        height: Math.round(bounds.height * scale),
      };
      const contents = view.webContents;
      // A hidden window's view may give capturePage nothing; DevTools' screenshot still works,
      // as for the preview tools (main/previewViews.ts).
      let image = await contents.capturePage();
      if (image.isEmpty()) {
        const attached = contents.debugger.isAttached();
        if (!attached) contents.debugger.attach("1.3");
        const { data } = (await contents.debugger.sendCommand("Page.captureScreenshot", {
          format: "png",
        })) as { data: string };
        if (!attached) contents.debugger.detach();
        image = nativeImage.createFromBuffer(Buffer.from(data, "base64"));
      }
      const rows = image.resize({ width: at.width, height: at.height }).toBitmap();
      const columns = Math.min(at.width, width - at.x);
      for (let row = 0; row < at.height && at.y + row < height; row++) {
        rows.copy(pixels, ((at.y + row) * width + at.x) * 4, row * at.width * 4, (row * at.width + columns) * 4);
      }
    }
    return nativeImage.createFromBitmap(pixels, { width, height }).toPNG().toString("base64");
  }, readFileSync(file).toString("base64"));
  if (png !== null) writeFileSync(file, Buffer.from(png, "base64"));
}
