import { describe, expect, it } from "vitest";

import { PER_GROUP, search, type Item } from "../src/renderer/palette/search";

const item = (group: Item["group"], title: string, detail?: string): Item => ({
  key: `${group}:${title}`,
  group,
  icon: "chats",
  title,
  detail,
  action: { kind: "command", run: () => {} },
});

const ITEMS = [
  item("Memory", "Rolling releases", "decision"),
  item("Commands", "Go to Issues"),
  item("Commands", "Show Terminal"),
  item("Files", "docs/payroll.md"),
  item("Files", "packages/core/src/NumberRoll.test.ts"),
  item("Files", "packages/core/src/NumberRoll.ts"),
  item("Workflows", "default", "Lead, workers, review"),
  item("Chats", "Number roll for scores", "Working"),
];

const found = (query: string, items = ITEMS) =>
  search(items, query).map(({ group, items }) => [group, items.map((each) => each.title)]);

describe("the palette's search", () => {
  it("groups what matches, in a fixed order, the best match of each first", () => {
    expect(found("roll")).toEqual([
      ["Chats", ["Number roll for scores"]],
      [
        "Files",
        [
          "packages/core/src/NumberRoll.ts",
          "packages/core/src/NumberRoll.test.ts",
          "docs/payroll.md",
        ],
      ],
      ["Memory", ["Rolling releases"]],
    ]);
  });

  it("needs every word, in any order and any case, in the title or the detail", () => {
    expect(found("ROLL number test")).toEqual([
      ["Files", ["packages/core/src/NumberRoll.test.ts"]],
    ]);
    expect(found("review")).toEqual([["Workflows", ["default"]]]);
    expect(found("roll nowhere")).toEqual([]);
  });

  it("puts a file whose name starts with the query before one that only holds it", () => {
    const files = ["src/domain.ts", "src/index/other.ts", "src/main.ts"];
    expect(found("main", files.map((path) => item("Files", path)))).toEqual([
      ["Files", ["src/main.ts", "src/domain.ts"]],
    ]);
  });

  it("shows only commands after >", () => {
    expect(found(">")).toEqual([["Commands", ["Go to Issues", "Show Terminal"]]]);
    expect(found("> term")).toEqual([["Commands", ["Show Terminal"]]]);
    expect(found(">roll")).toEqual([]);
  });

  it("starts with chats and commands while nothing is typed", () => {
    expect(found("  ").map(([group]) => group)).toEqual(["Chats", "Commands"]);
  });

  it("shows the first few of each group, but every command after >", () => {
    const many = Array.from({ length: PER_GROUP + 3 }, (_, n) => item("Commands", `Go ${n}`));
    expect(search(many, "go")[0].items).toHaveLength(PER_GROUP);
    expect(search(many, ">go")[0].items).toHaveLength(PER_GROUP + 3);
  });
});
