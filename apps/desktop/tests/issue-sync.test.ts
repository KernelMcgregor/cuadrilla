// One tracker kept in step (src/main/issueSync.ts), on a fake tracker, clock and timer.

import {
  type IssueTracker,
  matchStatus,
  type Quota,
  type TrackedIssue,
  TrackerError,
  TrackerRateLimitError,
  TrackerUnreachableError,
} from "@openfleet/forge";
import { beforeEach, describe, expect, it } from "vitest";

import { IssueSync, type PendingStatus, POLL_MS } from "../src/main/issueSync";

const STATUSES = ["Todo", "In progress", "Done"];
const MINUTE = 60_000;

const issue = (key: string, status: string): TrackedIssue => ({
  key,
  title: `Issue ${key}`,
  body: "",
  state: "open",
  status,
  labels: [],
  assignees: [],
  milestone: null,
  parent: null,
  subIssues: null,
  createdAt: "2026-11-02T09:15:00Z",
  updatedAt: "2026-11-02T09:15:00Z",
  url: null,
});

let now: number;
/** What the host holds, by key. */
let host: Map<string, string>;
let calls: string[];
/** Thrown by the next requests, while set. */
let failure: Error | null;
let quota: Quota | null;
/** When set, a write waits for it. */
let gate: Promise<void> | null;
let timer: { ms: number; work: () => void } | null;
let kept: PendingStatus[];
let changes: number;
/** Who the tracker says is signed in; a failure while it is null. */
let signedIn: string | null;
let askedMe: number;

function request(name: string): void {
  calls.push(name);
  if (failure) throw failure;
}

const tracker: IssueTracker = {
  kind: "github",
  about: async () => ({ public: false, enabled: true, labels: null }),
  update: () => Promise.reject(new Error("unused")),
  addSubIssue: () => Promise.reject(new Error("unused")),
  addBlocker: () => Promise.reject(new Error("unused")),
  async statuses() {
    if (failure) throw failure;
    return STATUSES;
  },
  async list() {
    request("list");
    return { issues: [...host].map(([key, status]) => issue(key, status)), warnings: [] };
  },
  async get(key) {
    request(`get ${key}`);
    return issue(key, host.get(key)!);
  },
  async setStatus(key, status) {
    request(`set ${key} ${status}`);
    await gate;
    host.set(key, matchStatus(status, STATUSES));
    return issue(key, host.get(key)!);
  },
  async create({ title }) {
    request(`create ${title}`);
    host.set("9", "Todo");
    return issue("9", "Todo");
  },
  comments: async () => [],
  comment: () => Promise.reject(new Error("unused")),
  subIssues: async () => [],
  async me() {
    askedMe += 1;
    if (signedIn === null) throw new TrackerUnreachableError("GitHub can't be reached.");
    return signedIn;
  },
  quota: () => quota,
};

const make = (waiting: PendingStatus[] = []) =>
  new IssueSync(
    tracker,
    {
      now: () => now,
      later(ms, work) {
        const mine = { ms, work };
        timer = mine;
        return () => {
          if (timer === mine) timer = null;
        };
      },
      changed: () => {
        changes += 1;
      },
      keep: (pending) => {
        kept = structuredClone(pending);
      },
    },
    waiting,
  );

const shown = (sync: IssueSync) =>
  Object.fromEntries(sync.list().map(({ key, status, pending }) => [key, pending ? `${status}…` : status]));

/** The timer goes off, and the read it starts ends. */
async function tick(sync: IssueSync): Promise<void> {
  const due = timer!;
  timer = null;
  now += due.ms;
  due.work();
  await sync.refresh();
}

beforeEach(() => {
  now = 1_000_000;
  host = new Map([
    ["1", "Todo"],
    ["2", "In progress"],
  ]);
  calls = [];
  failure = null;
  quota = null;
  gate = null;
  timer = null;
  kept = [];
  changes = 0;
  signedIn = "dev-one";
  askedMe = 0;
});

describe("IssueSync reading", () => {
  it("reads at the start and every two minutes until it stops", async () => {
    const sync = make();
    sync.start();
    await sync.refresh();
    expect(calls).toEqual(["list"]);
    expect(shown(sync)).toEqual({ "1": "Todo", "2": "In progress" });
    expect(sync.state()).toMatchObject({ syncedAt: now, stale: false, delayed: false, error: null });
    expect(timer?.ms).toBe(POLL_MS);

    host.set("1", "Done");
    await tick(sync);
    expect(shown(sync)).toEqual({ "1": "Done", "2": "In progress" });

    sync.stop();
    expect(timer).toBeNull();
    await sync.refresh();
    expect(timer).toBeNull(); // a read asked for by hand starts no more of them
  });

  it("keeps the last issues while the tracker can't be reached, and says so", async () => {
    const sync = make();
    sync.start();
    await sync.refresh();
    const readAt = now;
    failure = new TrackerUnreachableError("GitHub can't be reached.");
    await tick(sync);
    expect(shown(sync)).toEqual({ "1": "Todo", "2": "In progress" });
    expect(sync.state()).toMatchObject({ syncedAt: readAt, stale: true, error: "GitHub can't be reached." });
    failure = null;
    await tick(sync);
    expect(sync.state()).toMatchObject({ syncedAt: now, stale: false, error: null });
  });

  it("says who is signed in, asking until the tracker answers", async () => {
    signedIn = null;
    const sync = make();
    sync.start();
    await sync.refresh();
    expect(sync.state()).toMatchObject({ me: null, stale: false, error: null });
    signedIn = "dev-one";
    await tick(sync);
    expect(sync.state().me).toBe("dev-one");
    await tick(sync);
    expect(askedMe).toBe(2);
  });

  it("never shows the text of an error that isn't the tracker's own", async () => {
    failure = new Error("placeholder-secret-text");
    const sync = make();
    await sync.refresh();
    expect(sync.state().error).toBe("The issues couldn't be read.");
  });

  it("reads less often near the limit, then waits until it is full again", async () => {
    const sync = make();
    sync.start();
    quota = { remaining: 900, limit: 5000, resetAt: now + 50 * MINUTE };
    await sync.refresh();
    expect(timer?.ms).toBe(4 * POLL_MS);
    expect(sync.state().delayed).toBe(true);

    quota = { remaining: 200, limit: 5000, resetAt: now + 50 * MINUTE };
    await sync.refresh();
    expect(timer?.ms).toBe(50 * MINUTE);

    quota = { remaining: 4000, limit: 5000, resetAt: now + 50 * MINUTE };
    await sync.refresh();
    expect(timer?.ms).toBe(POLL_MS);
    expect(sync.state().delayed).toBe(false);
  });

  it("waits as long as a used-up limit asks", async () => {
    failure = new TrackerRateLimitError("GitHub's rate limit is used up.", now + 30 * MINUTE);
    const sync = make();
    sync.start();
    await sync.refresh();
    expect(timer?.ms).toBe(30 * MINUTE);
    expect(sync.state()).toMatchObject({ stale: true, delayed: true });
    failure = null;
    await tick(sync);
    expect(sync.state()).toMatchObject({ stale: false, delayed: false });
  });
});

describe("IssueSync changes", () => {
  it("shows a change before the tracker has it, and sends it without waiting for a read", async () => {
    const sync = make();
    await sync.refresh();
    let release = () => {};
    gate = new Promise((done) => {
      release = done;
    });
    changes = 0;
    const saved = sync.setStatus("1", "in progress");
    await Promise.resolve();
    expect(shown(sync)).toEqual({ "1": "In progress…", "2": "In progress" });
    expect(changes).toBe(1);
    release();
    expect(await saved).toBe("saved");
    expect(shown(sync)).toEqual({ "1": "In progress", "2": "In progress" });
    expect(calls).toEqual(["list", "set 1 In progress"]);
    expect(kept).toEqual([]);
  });

  it("sends nothing for the status it has", async () => {
    const sync = make();
    await sync.refresh();
    expect(await sync.setStatus("1", "Todo")).toBe("saved");
    expect(calls).toEqual(["list"]);
  });

  it("refuses an unknown status, and takes back one the tracker refuses", async () => {
    const sync = make();
    await sync.refresh();
    await expect(sync.setStatus("1", "Doing")).rejects.toThrow('There is no status "Doing"');
    failure = new TrackerError("Your GitHub sign-in isn't allowed to.");
    await expect(sync.setStatus("1", "Done")).rejects.toThrow("isn't allowed");
    expect(shown(sync)["1"]).toBe("Todo");
    expect(kept).toEqual([]);
  });

  it("keeps a change while the tracker can't be reached, and sends it before the next read", async () => {
    const sync = make();
    sync.start();
    await sync.refresh();
    failure = new TrackerUnreachableError("GitHub can't be reached.");
    expect(await sync.setStatus("1", "Done")).toBe("waiting");
    expect(shown(sync)["1"]).toBe("Done…");
    expect(kept).toEqual([{ key: "1", status: "Done", from: "Todo", waited: true }]);

    failure = null;
    calls = [];
    await tick(sync);
    expect(calls).toEqual(["get 1", "set 1 Done", "list"]);
    expect(host.get("1")).toBe("Done");
    expect(kept).toEqual([]);
  });

  it("sends what waited when the app last quit", async () => {
    const sync = make([{ key: "1", status: "Done", from: "Todo", waited: true }]);
    await sync.refresh();
    expect(host.get("1")).toBe("Done");
  });

  it("lets the source win when it changed too, and says so", async () => {
    const sync = make([{ key: "1", status: "Done", from: "Todo", waited: true }]);
    host.set("1", "In progress");
    await sync.refresh();
    expect(host.get("1")).toBe("In progress");
    expect(shown(sync)["1"]).toBe("In progress");
    expect(sync.state().warnings).toEqual([expect.stringContaining("it stays at In progress")]);
  });

  it("sends the last of several quick changes last", async () => {
    const sync = make();
    await sync.refresh();
    await Promise.all([sync.setStatus("1", "In progress"), sync.setStatus("1", "Done")]);
    expect(host.get("1")).toBe("Done");
    expect(shown(sync)["1"]).toBe("Done");
  });

  it("tells who changed it of a refusal, also when a read sent the change first", async () => {
    const sync = make();
    await sync.refresh();
    const reading = sync.refresh(); // queued before the change, so it sends it
    failure = new TrackerError("Your GitHub sign-in isn't allowed to.");
    await expect(sync.setStatus("1", "Done")).rejects.toThrow("isn't allowed");
    await reading;
    expect(calls.filter((call) => call.startsWith("set"))).toEqual(["set 1 Done"]);
  });

  it("keeps a change made before the tracker was ever reached", async () => {
    failure = new TrackerUnreachableError("GitHub can't be reached.");
    const sync = make();
    expect(await sync.setStatus("1", "done")).toBe("waiting");
    expect(kept).toEqual([{ key: "1", status: "done", waited: true }]);
    failure = null;
    await sync.refresh();
    expect(host.get("1")).toBe("Done");
    expect(shown(sync)["1"]).toBe("Done");
  });

  it("doesn't let a read that began before a change undo it", async () => {
    const sync = make();
    await sync.refresh();
    const reading = sync.refresh();
    const saved = sync.setStatus("1", "Done");
    await Promise.all([reading, saved]);
    expect(shown(sync)["1"]).toBe("Done");
  });

  it("shows an issue it creates at once", async () => {
    const sync = make();
    await sync.refresh();
    await sync.create({ title: "New one" });
    expect(shown(sync)["9"]).toBe("Todo");
  });
});
