import { describe, expect, it } from "vitest";

import { joinMessage, splitMessage } from "../src/renderer/changes/message";

describe("a commit's message", () => {
  it.each([
    ["Fix it", "Fix it", ""],
    ["Fix it\n\nWhy.\n\nMore.\n", "Fix it", "Why.\n\nMore."],
    // As git reads it: the subject goes on to the first blank line.
    ["Fix it\nand that\n \nWhy.", "Fix it and that", "Why."],
    ["", "", ""],
  ])("splits %j", (message, subject, body) => {
    expect(splitMessage(message)).toEqual({ subject, body });
  });

  it("joins the two with a blank line, and leaves out an empty body", () => {
    expect(joinMessage({ subject: " Fix it ", body: "Why.\n" })).toBe("Fix it\n\nWhy.");
    expect(joinMessage({ subject: "Fix it", body: " " })).toBe("Fix it");
  });
});
