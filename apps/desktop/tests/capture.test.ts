import { describe, expect, it } from "vitest";

import { untilShot, type Shot } from "../src/main/capture";

const QUICK = { withinMs: 200, everyMs: 1 };

/** An attempt that fails `times` times, then gives an image. */
function failing(times: number) {
  let tries = 0;
  return {
    get tries() {
      return tries;
    },
    attempt: async (): Promise<Shot> =>
      ++tries > times ? { data: "iVBOR" } : { failures: ["UnknownVizError", "no data"] },
  };
}

describe("untilShot", () => {
  it("gives the first image without nudging", async () => {
    const page = failing(0);
    const nudges: number[] = [];
    await expect(untilShot(page.attempt, (n) => nudges.push(n), QUICK)).resolves.toEqual({
      data: "iVBOR",
    });
    expect(page.tries).toBe(1);
    expect(nudges).toEqual([]);
  });

  it("nudges the page after each failed try, counting them, until it gives an image", async () => {
    const page = failing(3);
    const nudges: number[] = [];
    await expect(untilShot(page.attempt, (n) => nudges.push(n), QUICK)).resolves.toEqual({
      data: "iVBOR",
    });
    expect(page.tries).toBe(4);
    expect(nudges).toEqual([1, 2, 3]);
  });

  it("gives up after the time allowed, with the last failures", async () => {
    const page = failing(Number.POSITIVE_INFINITY);
    const started = Date.now();
    await expect(
      untilShot(page.attempt, () => {}, { withinMs: 30, everyMs: 5 }),
    ).rejects.toThrow("the page gave no screenshot (UnknownVizError; no data)");
    expect(Date.now() - started).toBeGreaterThanOrEqual(30);
    expect(page.tries).toBeGreaterThan(1);
  });
});
