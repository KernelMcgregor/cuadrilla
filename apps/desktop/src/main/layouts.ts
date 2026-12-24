// The IDE's layout, saved per repo under the service's home: <home>/desktop/layouts/<digest>.json.
// In the home rather than Electron's userData, so a development run with a temporary home never
// touches real state (AGENTS.md). The renderer validates what it loads (layout/model.ts).

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Larger than any real layout; the IPC caller is the renderer, which is not trusted with disk. */
const MAX_BYTES = 64 * 1024;

export class LayoutStore {
  private readonly dir: string;
  /** Saves run one after another, so the last one called is the one kept. */
  private queue: Promise<unknown> = Promise.resolve();

  /** `folder`: under <home>/desktop; other settings keep their own (the trackers' in
   *  trackers.ts, and the user's appearance in index.ts). */
  constructor(
    home: string,
    folder = "layouts",
    private readonly maxBytes = MAX_BYTES,
  ) {
    this.dir = join(home, "desktop", folder);
  }

  private file(repo: string): string {
    const digest = createHash("sha256").update(repo).digest("hex").slice(0, 16);
    return join(this.dir, `${digest}.json`);
  }

  /** The repo's saved layout, or null when there is none or it isn't JSON. */
  async load(repo: string): Promise<unknown> {
    try {
      return JSON.parse(await readFile(this.file(repo), "utf8"));
    } catch {
      return null;
    }
  }

  /** Saves the repo's layout: written to a temporary file, then renamed over the old one. */
  save(repo: string, layout: unknown): Promise<void> {
    const text = JSON.stringify(layout);
    if (text === undefined || Buffer.byteLength(text) > this.maxBytes) {
      return Promise.reject(new Error("layout is too large to save"));
    }
    const write = async () => {
      await mkdir(this.dir, { recursive: true });
      const target = this.file(repo);
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, text);
        await rename(temporary, target);
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
    };
    const saved = this.queue.then(write, write);
    this.queue = saved.catch(() => {});
    return saved;
  }
}
