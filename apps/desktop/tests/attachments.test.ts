import { describe, expect, it } from "vitest";

import { fence, hunks, label, withAttachments } from "../src/renderer/session/attachments";

const PATCH = [
  "diff --git a/src/login.ts b/src/login.ts",
  "index 1111111..2222222 100644",
  "--- a/src/login.ts",
  "+++ b/src/login.ts",
  "@@ -1,3 +1,4 @@ export function login() {",
  " const a = 1;",
  "+const b = 2;",
  " const c = 3;",
  "@@ -10,2 +11,2 @@",
  "-old();",
  "+next();",
  "",
].join("\n");

describe("hunks", () => {
  it("splits a patch into its hunks, without the file headers", () => {
    expect(hunks(PATCH)).toEqual([
      {
        header: "@@ -1,3 +1,4 @@ export function login() {",
        text: "@@ -1,3 +1,4 @@ export function login() {\n const a = 1;\n+const b = 2;\n const c = 3;",
      },
      { header: "@@ -10,2 +11,2 @@", text: "@@ -10,2 +11,2 @@\n-old();\n+next();" },
    ]);
  });

  it("keeps a context line whose space was stripped, but not the patch's last newline", () => {
    expect(hunks("@@ -1,3 +1,3 @@\n a\n\n-b\n+c\n")).toEqual([
      { header: "@@ -1,3 +1,3 @@", text: "@@ -1,3 +1,3 @@\n a\n\n-b\n+c" },
    ]);
  });

  it("finds none in a patch without hunks", () => {
    expect(hunks("")).toEqual([]);
    expect(hunks("Binary files a/x.png and b/x.png differ")).toEqual([]);
  });
});

describe("fence", () => {
  it("is longer than any run of backticks in the text", () => {
    expect(fence("plain")).toBe("```");
    expect(fence("a ``` b")).toBe("````");
    expect(fence("`````")).toBe("``````");
  });
});

describe("withAttachments", () => {
  it("leaves a message without attachments as it is", () => {
    expect(withAttachments("hello", [])).toBe("hello");
  });

  it("adds each attachment after the message", () => {
    const body = withAttachments("look at these", [
      { kind: "file", path: "src/login.ts" },
      { kind: "terminal", text: "$ npm test\n1 failed" },
      { kind: "hunk", path: "src/login.ts", header: "@@ -10,2 +11,2 @@", text: "@@ -10,2 +11,2 @@\n-old();\n+next();" },
    ]);
    expect(body).toBe(
      [
        "look at these",
        "Attached file: `src/login.ts` (in your worktree)",
        "Selected in your terminal:\n```\n$ npm test\n1 failed\n```",
        "A hunk of your changes in `src/login.ts`:\n```diff\n@@ -10,2 +11,2 @@\n-old();\n+next();\n```",
      ].join("\n\n"),
    );
  });

  it("sends attachments alone when there is no message", () => {
    expect(withAttachments("  ", [{ kind: "file", path: "a.md" }])).toBe(
      "Attached file: `a.md` (in your worktree)",
    );
  });

  it("fences a selection that holds a fence", () => {
    expect(withAttachments("", [{ kind: "terminal", text: "```js\nx\n```" }])).toBe(
      "Selected in your terminal:\n````\n```js\nx\n```\n````",
    );
  });
});

describe("label", () => {
  it("names each attachment in a few words", () => {
    expect(label({ kind: "file", path: "src/login.ts" })).toBe("src/login.ts");
    expect(label({ kind: "terminal", text: "a\nb\nc" })).toBe("Terminal selection (3 lines)");
    expect(label({ kind: "hunk", path: "src/login.ts", header: "@@ -10,2 +11,2 @@", text: "" })).toBe(
      "src/login.ts @@ -10,2 +11,2 @@",
    );
  });
});
