import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { repoRoot, sourceTags, tagSource } from "../src/index";

/** The data-source values in `code`, in order. */
const tags = (code: string) => [...code.matchAll(/data-source="([^"]*)"/g)].map((m) => m[1]);

describe("tagSource", () => {
  it("tags each host element with its file, line and column", () => {
    const code = [
      "export function App() {",
      "  return (",
      "    <main>",
      '      <button className="save">Save</button>',
      "    </main>",
      "  );",
      "}",
    ].join("\n");
    const out = tagSource(code, "src/App.tsx", "src/App.tsx");
    expect(out?.code).toContain('<main data-source="src/App.tsx:3:5">');
    expect(out?.code).toContain('<button data-source="src/App.tsx:4:7" className="save">');
    expect(tags(out!.code)).toEqual(["src/App.tsx:3:5", "src/App.tsx:4:7"]);
    expect(out?.map.mappings).not.toBe("");
  });

  it("leaves components, fragments and elements already tagged alone", () => {
    const code = [
      "const x = (",
      "  <>",
      "    <Card>",
      "      <ui.Button />",
      '      <span data-source="kept:1:1" />',
      "      <my-widget />",
      "      <svg:rect />",
      "    </Card>",
      "  </>",
      ");",
    ].join("\n");
    const out = tagSource(code, "src/x.jsx", "src/x.jsx");
    expect(tags(out!.code)).toEqual(["kept:1:1", "src/x.jsx:6:7"]);
  });

  it("counts columns in characters, after text that isn't ASCII", () => {
    const code = 'const é = "日本語"; const x = <p>ok</p>;';
    const out = tagSource(code, "src/a.tsx", "src/a.tsx");
    expect(tags(out!.code)).toEqual([`src/a.tsx:1:${code.indexOf("<p>") + 1}`]);
  });

  it("parses TypeScript in .tsx, and changes nothing without JSX", () => {
    const typed = "const f = <T,>(x: T): T => x; export const v = <div>{f<number>(1)}</div>;";
    expect(tags(tagSource(typed, "src/a.tsx", "src/a.tsx")!.code)).toEqual(["src/a.tsx:1:48"]);
    expect(tagSource("export const n: number = 1;", "src/b.tsx", "src/b.tsx")).toBeNull();
  });

  it("puts a path with a quote or ampersand safely in the attribute", () => {
    const out = tagSource("<b />", "x", 'we"ird & co/a.jsx');
    expect(out?.code).toBe('<b data-source="we&quot;ird &amp; co/a.jsx:1:1" />');
  });
});

describe("repoRoot", () => {
  it("is the nearest folder with a .git, a file in a worktree, else null", () => {
    const top = mkdtempSync(join(tmpdir(), "my-app-"));
    mkdirSync(join(top, "apps", "web", "src"), { recursive: true });
    writeFileSync(join(top, ".git"), "gitdir: /elsewhere\n");
    expect(repoRoot(join(top, "apps", "web"))).toBe(top);
    const loose = mkdtempSync(join(tmpdir(), "loose-"));
    expect(repoRoot(loose)).toBeNull();
  });
});

describe("sourceTags", () => {
  /** The plugin's transform, after Vite has told it its root. */
  function plugin(root: string, options = {}) {
    const tagger = sourceTags(options);
    (tagger.configResolved as (config: { root: string }) => void)({ root });
    const transform = tagger.transform as (code: string, id: string) => { code: string } | null;
    return { tagger, transform };
  }

  it("runs in the dev server only, before the JSX transform", () => {
    const { tagger } = plugin("/tmp/x");
    expect(tagger.apply).toBe("serve");
    expect(tagger.enforce).toBe("pre");
  });

  it("tags the app's .jsx and .tsx files, relative to the repo's top", () => {
    const top = mkdtempSync(join(tmpdir(), "my-app-"));
    mkdirSync(join(top, ".git"));
    const app = join(top, "apps", "web");
    const { transform } = plugin(app);
    const out = transform("export const A = <div />;", join(app, "src", "A.tsx?v=1"));
    expect(tags(out!.code)).toEqual(["apps/web/src/A.tsx:1:18"]);
  });

  it("leaves dependencies, other files and virtual modules alone", () => {
    const { transform } = plugin("/src/my-app");
    const jsx = "export const A = <div />;";
    expect(transform(jsx, "/src/my-app/node_modules/ui/A.jsx")).toBeNull();
    expect(transform(jsx, "/src/my-app/src/a.ts")).toBeNull();
    expect(transform(jsx, "\0virtual:a.jsx")).toBeNull();
  });

  it("makes paths relative to the root it is given", () => {
    const { transform } = plugin("/src/my-app/web", { root: "/src/my-app" });
    const out = transform("export const A = <div />;", "/src/my-app/web/src/A.jsx");
    expect(tags(out!.code)).toEqual(["web/src/A.jsx:1:18"]);
  });

  it("passes over a file it can't parse, for the JSX transform to report", () => {
    const { transform } = plugin("/src/my-app");
    expect(transform("export const A = <div>;", "/src/my-app/src/A.jsx")).toBeNull();
  });
});
