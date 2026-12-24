// How far a shot is from its design image, measured in the app's main process with Electron's
// own image decoder, so the check needs no image library: the share of pixels whose colour
// differs by more than a little in any channel, after scaling the shot to the design's size.
// It also writes the two side by side, design on the left, for the pull request's comment.

import { writeFileSync } from "node:fs";

import type { ElectronApplication } from "@playwright/test";

export interface Score {
  file: string;
  /** Share of differing pixels, 0 to 1; null when the shot has no design image to match. */
  differs: number | null;
  /** The side-by-side image, when there is one. */
  side: string | null;
}

/** A channel may differ by this much (of 255) before its pixel counts as different: enough
 *  to pass over antialiasing, not a change of colour. */
export const TOLERANCE = 24;

export async function compare(
  app: ElectronApplication,
  design: string,
  shot: string,
  side: string,
): Promise<Score> {
  const { differs, png } = await app.evaluate(
    ({ nativeImage }, { design, shot, tolerance }) => {
      const want = nativeImage.createFromPath(design);
      const { width, height } = want.getSize();
      const got = nativeImage.createFromPath(shot).resize({ width, height, quality: "best" });
      const a = want.toBitmap();
      const b = got.toBitmap();
      let different = 0;
      for (let i = 0; i < a.length; i += 4) {
        if (
          Math.abs(a[i] - b[i]) > tolerance ||
          Math.abs(a[i + 1] - b[i + 1]) > tolerance ||
          Math.abs(a[i + 2] - b[i + 2]) > tolerance
        )
          different++;
      }
      const both = Buffer.alloc(width * 2 * height * 4);
      for (let row = 0; row < height; row++) {
        a.copy(both, row * width * 8, row * width * 4, (row + 1) * width * 4);
        b.copy(both, row * width * 8 + width * 4, row * width * 4, (row + 1) * width * 4);
      }
      const png = nativeImage.createFromBitmap(both, { width: width * 2, height }).toPNG();
      return { differs: different / (width * height), png: png.toString("base64") };
    },
    { design, shot, tolerance: TOLERANCE },
  );
  writeFileSync(side, Buffer.from(png, "base64"));
  return { file: shot, differs, side };
}
