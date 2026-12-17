// A screenshot tried until the page gives one: apart from previewViews.ts, which needs Electron,
// so the tests can load it.

export type Shot = { data: string } | { failures: string[] };

export interface Retry {
  /** How long to keep trying. */
  withinMs: number;
  /** The pause between tries. */
  everyMs: number;
}

/** The first image `attempt` gives within `retry.withinMs`. After each failed try `nudge` is
 *  told how many tries have failed, to make the page draw a frame: a page that has nothing new
 *  to draw may never give one on its own. The last failures are in the error when none comes. */
export async function untilShot(
  attempt: () => Promise<Shot>,
  nudge: (failed: number) => void,
  retry: Retry,
): Promise<{ data: string }> {
  const deadline = Date.now() + retry.withinMs;
  for (let failed = 1; ; failed++) {
    const shot = await attempt();
    if ("data" in shot) return shot;
    if (Date.now() >= deadline) {
      throw new Error(`the page gave no screenshot (${shot.failures.join("; ")})`);
    }
    nudge(failed);
    await new Promise((done) => setTimeout(done, retry.everyMs));
  }
}
