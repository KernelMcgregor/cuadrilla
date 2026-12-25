import { describe, expect, it } from "vitest";

import type { GitGraph, GraphCommit } from "../src/main/git";
import { columnsOf, layOut, orderCommits, type Row } from "../src/renderer/graph/lanes";
import { graph } from "./fixtures/graph";

/** A graph from `hash branch minutes-ago parents…`, the newest given in any order. */
function drawn(lines: string[], heads: Record<string, string>, fields: Partial<GitGraph> = {}): GitGraph {
  const now = Date.UTC(2026, 0, 1);
  return {
    base: "main",
    truncated: false,
    branches: Object.entries(heads).map(([name, head]) => ({ name, head, upstream: null })),
    commits: lines.map((line): GraphCommit => {
      const [hash, branch, minutes, ...parents] = line.split(" ");
      return {
        hash,
        branch,
        parents,
        refs: [],
        message: hash,
        committerDate: new Date(now - Number(minutes) * 60_000).toISOString(),
        author: "Dev",
        yours: false,
        sync: null,
      };
    }),
    ...fields,
  };
}

const hashes = (rows: readonly { hash: string }[]) => rows.map(({ hash }) => hash).join(" ");
const at = (rows: Row[]) => rows.map((row) => `${row.commit.hash}:${row.column}:${row.colour}`);
/** `in 1>0` for each line of the commit's row. */
const lines = (rows: Row[], hash: string) =>
  rows.find((row) => row.commit.hash === hash)!.lines.map(({ kind, from, to }) => `${kind} ${from}>${to}`);

/** docs/design/16-view-source-control.png. */
const DESIGN = drawn(
  [
    "ui chat/number-roll 8 core",
    "core chat/number-roll 16 release",
    "retry chat/espn-fix 22 parse",
    "plan chat/interrupt-queue 31 release",
    "parse chat/espn-fix 40 release",
    "typo main 120 bump",
    "bump main 300 release",
    "release main 3000",
  ],
  { main: "typo", "chat/number-roll": "ui", "chat/espn-fix": "retry", "chat/interrupt-queue": "plan" },
);

describe("the design's screen", () => {
  it("has the base's commits first, then the newest, with their common one last", () => {
    expect(hashes(orderCommits(DESIGN))).toBe("typo bump ui core retry plan parse release");
  });

  it("gives each branch a lane and a colour, the base's on the left", () => {
    const rows = layOut(DESIGN);
    expect(at(rows)).toEqual([
      "typo:0:0",
      "bump:0:0",
      "ui:1:1",
      "core:1:1",
      "retry:2:2",
      "plan:3:3",
      "parse:2:2",
      "release:0:0",
    ]);
    expect(columnsOf(rows)).toBe(4);
    // Nothing runs into the first, and every lane ends in the last.
    expect(lines(rows, "typo")).toEqual(["out 0>0"]);
    expect(lines(rows, "release")).toEqual(["in 0>0", "in 1>0", "in 2>0", "in 3>0"]);
    expect(lines(rows, "parse")).toEqual(["through 0>0", "through 1>1", "in 2>2", "through 3>3", "out 2>2"]);
  });

  it("narrows to one branch", () => {
    const rows = layOut(DESIGN, "chat/espn-fix");
    expect(at(rows)).toEqual(["retry:1:1", "parse:1:1", "release:0:0"]);
    // The base's lane starts at its first commit.
    expect(lines(rows, "parse")).toEqual(["in 1>1", "out 1>1"]);
    expect(lines(rows, "release")).toEqual(["in 1>0"]);
  });
});

describe("layOut", () => {
  it("always puts a commit after its children, whatever its date", () => {
    const skewed = drawn(["a main 50 b", "b main 5 c", "c main 90"], { main: "a" });
    expect(hashes(orderCommits(skewed))).toBe("a b c");
  });

  it("opens a lane for a merged branch and closes it where that started", () => {
    const rows = layOut(graph());
    expect(lines(rows, "c5")).toContain("out 0>1");
    const merged = rows.find((row) => row.commit.hash === "c4")!;
    expect([merged.column, rows.find((row) => row.commit.hash === "c5")!.lines.at(-1)?.colour]).toEqual([
      1,
      merged.colour,
    ]);
    expect(lines(rows, "c3")).toContain("in 1>0");
  });

  it("gives a merged branch that is gone a colour apart, and leaves the base its own", () => {
    const rows = layOut(
      drawn(
        ["m main 1 a x2", "x2 main 2 x1", "x1 main 3 r", "a main 4 r", "r main 5"],
        { main: "m" },
      ),
    );
    expect(at(rows)).toEqual(["m:0:0", "x2:1:1", "x1:1:1", "a:0:0", "r:0:0"]);
  });

  it("joins a lane that already waits for the merged commit", () => {
    // topic merges main's head, which main's own lane waits for.
    const rows = layOut(
      drawn(["m topic 1 t a", "a main 2 r", "t topic 3 r", "r main 4"], { main: "a", topic: "m" }),
    );
    expect(at(rows)).toEqual(["m:1:1", "a:0:0", "t:1:1", "r:0:0"]);
    expect(lines(rows, "m")).toEqual(["out 1>1", "out 1>0"]);
    expect(lines(rows, "a")).toEqual(["in 0>0", "through 1>1", "out 0>0"]);
    expect(columnsOf(rows)).toBe(2);
  });

  it("draws branches that merged each other", () => {
    const rows = layOut(
      drawn(
        ["x2 x 1 x1 y1", "y2 main 2 y1 x1", "x1 x 3 r", "y1 main 4 r", "r main 5"],
        { main: "y2", x: "x2" },
      ),
    );
    expect(rows.map((row) => row.commit.hash).at(-1)).toBe("r");
    // Every line ends in a lane that goes on from there in the next row.
    rows.slice(0, -1).forEach((row, i) => {
      const down = row.lines.filter((line) => line.kind !== "in").map((line) => line.to);
      const up = rows[i + 1].lines.filter((line) => line.kind !== "out").map((line) => line.from);
      expect([...new Set(down)].sort()).toEqual([...new Set(up)].sort());
    });
  });

  it("ends the lanes of a log cut short", () => {
    const cut = drawn(["a main 1", "b topic 2"], { main: "a", topic: "b" }, { truncated: true });
    expect(layOut(cut).map((row) => row.lines)).toEqual([[], []]);
  });

  it("draws what is to pull in the base's colour, before the base's own commits", () => {
    const behind = drawn(["theirs origin/main 1 mine", "mine main 2"], { main: "mine" });
    behind.branches[0].upstream = "origin/main";
    behind.commits[0].refs = [{ name: "origin/main", kind: "remote" }];
    expect(at(layOut(behind))).toEqual(["theirs:0:0", "mine:0:0"]);
    expect(hashes(orderCommits(behind, "main"))).toBe("theirs mine");
  });

  it("takes the colours in turn when there are more branches than colours", () => {
    const heads = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`b${i}`, `h${i}`]));
    const many = drawn(
      ["m main 0 r", ...Object.entries(heads).map(([name, head], i) => `${head} ${name} ${i + 1} r`), "r main 99"],
      { main: "m", ...heads },
    );
    expect(layOut(many).map((row) => row.colour)).toEqual([0, 1, 2, 3, 4, 5, 6, 1, 2, 0]);
  });
});
