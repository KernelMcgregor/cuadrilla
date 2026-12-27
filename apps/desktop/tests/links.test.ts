// Which addresses a text may lead to (src/main/links.ts).

import { expect, it } from "vitest";

import { isImageAddress, isOutsideLink } from "../src/main/links";

it("opens web and mail addresses only", () => {
  for (const url of ["https://example.com/a", "http://localhost:3000", "mailto:dev@example.com"]) {
    expect(isOutsideLink(url)).toBe(true);
  }
  for (const url of ["file:///etc/hosts", "javascript:alert(1)", "x-apple.systempreferences:a", "docs/a.md", "#a", ""]) {
    expect(isOutsideLink(url)).toBe(false);
  }
});

it("loads images from https only", () => {
  expect(isImageAddress("https://example.com/a.png")).toBe(true);
  for (const url of ["http://example.com/a.png", "data:image/png;base64,AA", "file:///a.png", "a.png"]) {
    expect(isImageAddress(url)).toBe(false);
  }
});
