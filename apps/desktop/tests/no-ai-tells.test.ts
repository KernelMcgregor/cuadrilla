// The owner's rule (issue #578): the app reports errors only, inline. No toast, no success
// message, no line that explains a field or a button; success shows by the UI changing.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const RENDERER = join(__dirname, "../src/renderer");

/** Each renderer file and its source, without comments. */
const sources = readdirSync(RENDERER, { recursive: true, encoding: "utf8" })
  .filter((name) => /\.(tsx?|css)$/.test(name))
  .map((name) => ({
    name: name.replaceAll("\\", "/"),
    text: readFileSync(join(RENDERER, name), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, ""),
  }));

const TOAST = /toast|snackbar/i;
const TELL = /(?:^|-)(?:hints?|notice|sent|saved|success|toast|snackbar)(?:-|$)/;

/** Progress and what a screen reader needs, never "it worked". Add a file only for those. */
const STATUS = [
  "design/Announce.tsx", // read out, never drawn
  "dictation/Dictation.tsx", // Connecting…, Listening
  "forge/SignIn.tsx", // the code to type while the sign-in waits
  "palette/Palette.tsx", // how many results
  "settings/CapabilitySettings.tsx", // Installing…
  "settings/DictationSettings.tsx", // the model's download
  "welcome/StartDialog.tsx", // Cloning…
  "welcome/Welcome.tsx", // Opening…
];

/** The class names a file gives (tsx) or styles (css). */
function classes({ name, text }: { name: string; text: string }): string[] {
  if (name.endsWith(".css")) return [...text.matchAll(/\.([a-z][\w-]*)/gi)].map(([, it]) => it);
  // Every string inside `className="…"` or `className={…}`, so both sides of a condition count.
  return [...text.matchAll(/className=(?:"([^"]*)"|\{([^}]*)\})/g)].flatMap(([, plain, code]) =>
    plain !== undefined
      ? plain.split(/\s+/)
      : [...code.matchAll(/["'`]([^"'`]*)["'`]/g)].flatMap(([, it]) => it.split(/\s+/)),
  );
}

/** What each file has that the rule forbids, as `file: what`. */
const found = (look: (source: { name: string; text: string }) => string[]) =>
  sources.flatMap((source) => look(source).map((what) => `${source.name}: ${what}`));

describe("the app says errors only", () => {
  it("knows a tell when it sees one", () => {
    const tsx = (text: string) => classes({ name: "a.tsx", text }).filter((it) => TELL.test(it));
    expect(tsx('<p className="hint">')).toEqual(["hint"]);
    expect(tsx('<p className="ui-field-hint muted">')).toEqual(["ui-field-hint"]);
    expect(tsx('<p className={failed ? "error" : "notice"}>')).toEqual(["notice"]);
    expect(tsx('<p className="consent presents">')).toEqual([]);
    expect(classes({ name: "a.css", text: ".pr .sent {" })).toContain("sent");
  });

  it("has no toast or snackbar", () => {
    expect(
      found(({ name, text }) => [
        ...(TOAST.test(name) ? ["the file's name"] : []),
        ...(text.match(new RegExp(`\\w*(?:${TOAST.source})\\w*`, "gi")) ?? []),
      ]),
    ).toEqual([]);
  });

  it("has no class for a hint, a notice or a success message", () => {
    expect(found((source) => classes(source).filter((it) => TELL.test(it)))).toEqual([]);
  });

  it("gives no control a hint", () => {
    expect(found(({ text }) => text.match(/\bhint(?:=|\?:|:)/g) ?? [])).toEqual([]);
  });

  it("announces only progress", () => {
    const status = sources.filter(
      ({ name, text }) => name.endsWith(".tsx") && /role=(?:"status"|\{[^}]*"status")/.test(text),
    );
    expect(status.map(({ name }) => name).sort()).toEqual(STATUS);
  });

  it("puts no reply's status, and no internal name of the service, in an error", () => {
    const main = join(__dirname, "../src/main");
    const errors = readdirSync(main, { encoding: "utf8" })
      .filter((name) => name.endsWith(".ts") && name !== "stackSource.ts") // never shown
      .map((name) => ({ name, text: readFileSync(join(main, name), "utf8") }))
      .concat(sources)
      .flatMap(({ name, text }) =>
        (text.match(/new Error\([^;]*;/g) ?? []).map((error) => ({ name, error })),
      )
      .filter(({ error }) => /\$\{[^}]*\.status\b|["'`]agentd [a-z]/.test(error));
    expect(errors).toEqual([]);
  });

  it("shows no raw JSON, but where you ask for it", () => {
    const asked = "chat/ResultCard.tsx"; // Show raw, on a worker's result
    expect(
      found(({ name, text }) =>
        name.endsWith(".tsx") && name !== asked ? (text.match(/>\s*\{\s*JSON\.stringify\(/g) ?? []) : [],
      ),
    ).toEqual([]);
  });
});
