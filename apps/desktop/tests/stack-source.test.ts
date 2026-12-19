import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import MagicString from "magic-string";
import { describe, expect, it } from "vitest";

import { appFrames, fetchLimited, MODULE_LIMIT, stackSource } from "../src/main/stackSource";

const ORIGIN = "http://localhost:5173";
const PAGE = `${ORIGIN}/`;

/** React 19's `_debugStack` for an element made in `SaveButton`, as Chromium writes it. */
const STACK = [
  "Error: react-stack-top-frame",
  `    at exports.jsxDEV (${ORIGIN}/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1a2b:250:30)`,
  `    at SaveButton (${ORIGIN}/src/App.tsx?t=1700000000000:24:30)`,
  `    at App (${ORIGIN}/src/App.tsx?t=1700000000000:8:20)`,
].join("\n");

/** What the dev server serves for /src/App.tsx: the original with a line put before it (as a
 *  transform would), and its source map, inline or at `mapUrl`. */
function served(mapUrl?: string) {
  const original = ["export function SaveButton() {", "  return <button>Save</button>;", "}"].join("\n");
  const code = new MagicString(original);
  code.prepend("import { jsxDEV } from 'react/jsx-dev-runtime';\n".repeat(22));
  const map = code.generateMap({ hires: true, source: "/src/my-app/src/App.tsx", includeContent: false });
  const json = JSON.stringify({ ...map, sources: ["/src/my-app/src/App.tsx"] });
  const link = mapUrl ?? `data:application/json;base64,${Buffer.from(json).toString("base64")}`;
  return { module: `${code.toString()}\n//# sourceMappingURL=${link}\n`, json };
}

/** A fetch of these URLs' bodies, recording what it was asked. */
function fetching(bodies: Record<string, string>) {
  const asked: string[] = [];
  const fetchText = async (url: string) => {
    asked.push(url);
    if (!(url in bodies)) throw new Error(`404 ${url}`);
    return bodies[url]!;
  };
  return { fetchText, asked };
}

describe("appFrames", () => {
  it("are the frames of the page's own code, past React's and Vite's", () => {
    expect(appFrames(STACK, PAGE)).toEqual([
      { url: `${ORIGIN}/src/App.tsx?t=1700000000000`, line: 24, column: 30 },
      { url: `${ORIGIN}/src/App.tsx?t=1700000000000`, line: 8, column: 20 },
    ]);
  });

  it("skips frames of other origins, dependencies and Vite's own modules", () => {
    const stack = [
      "Error: react-stack-top-frame",
      "    at x (http://cdn.example.com/lib.js:1:1)",
      `    at y (${ORIGIN}/@react-refresh:3:3)`,
      `    at z (${ORIGIN}/@fs/src/my-app/node_modules/ui/index.js:2:2)`,
      `    at ${ORIGIN}/src/main.tsx:5:9`,
    ].join("\n");
    expect(appFrames(stack, PAGE)).toEqual([{ url: `${ORIGIN}/src/main.tsx`, line: 5, column: 9 }]);
    expect(appFrames("Error: x\n    at y (http://cdn.example.com/a.js:1:1)", PAGE)).toEqual([]);
    expect(appFrames("not a stack", PAGE)).toEqual([]);
  });
});

describe("stackSource", () => {
  it("maps the frame back through the module's inline source map", async () => {
    const { module } = served();
    const { fetchText, asked } = fetching({ [`${ORIGIN}/src/App.tsx?t=1700000000000`]: module });
    // Line 24 of the served module is line 2 of the original (22 lines were put before it).
    expect(await stackSource(STACK, PAGE, fetchText)).toEqual({
      file: "/src/my-app/src/App.tsx",
      line: 2,
      column: 30,
    });
    expect(asked).toEqual([`${ORIGIN}/src/App.tsx?t=1700000000000`]);
  });

  it("passes over a frame whose source is a dependency's, as Vite's prebundled React is", async () => {
    const runtime = `${ORIGIN}/@fs/tmp/vite-cache/deps/react_jsx-dev-runtime.js?v=1a2b`;
    const stack = STACK.replace(`${ORIGIN}/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1a2b`, runtime);
    const dependency = JSON.stringify({
      version: 3,
      sources: ["/src/my-app/node_modules/react/cjs/react-jsx-dev-runtime.development.js"],
      names: [],
      mappings: Array(250).fill("").join(";") + ";AAAA",
    });
    const { fetchText, asked } = fetching({
      [runtime]: `x;\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(dependency).toString("base64")}`,
      [`${ORIGIN}/src/App.tsx?t=1700000000000`]: served().module,
    });
    expect(await stackSource(stack, PAGE, fetchText)).toMatchObject({ file: "/src/my-app/src/App.tsx", line: 2 });
    expect(asked[0]).toBe(runtime);
  });

  it("reads a map the module links to, on the page's origin only", async () => {
    const linked = served("App.tsx.map");
    const { fetchText } = fetching({
      [`${ORIGIN}/src/App.tsx?t=1700000000000`]: linked.module,
      [`${ORIGIN}/src/App.tsx.map`]: linked.json,
    });
    expect((await stackSource(STACK, PAGE, fetchText))?.line).toBe(2);

    const elsewhere = served("http://cdn.example.com/App.tsx.map");
    const refused = fetching({ [`${ORIGIN}/src/App.tsx?t=1700000000000`]: elsewhere.module });
    expect(await stackSource(STACK, PAGE, refused.fetchText)).toBeNull();
    expect(refused.asked.every((url) => url.startsWith(`${ORIGIN}/src/App.tsx`))).toBe(true);
  });

  it("gives null for a module without a map, a fetch that fails, or a frame the map lacks", async () => {
    const url = `${ORIGIN}/src/App.tsx?t=1700000000000`;
    expect(await stackSource(STACK, PAGE, fetching({ [url]: "export {};" }).fetchText)).toBeNull();
    expect(await stackSource(STACK, PAGE, fetching({}).fetchText)).toBeNull();
    const far = STACK.replace(":24:30", ":999:1");
    expect(await stackSource(far, PAGE, fetching({ [url]: served().module }).fetchText)).toBeNull();
    expect(await stackSource(null, PAGE, fetching({}).fetchText)).toBeNull();
  });

  it("names a source served from the dev server by its path from the server's root", async () => {
    const url = `${ORIGIN}/src/App.tsx?t=1700000000000`;
    const mapWith = (source: string) => {
      const map = { version: 3, sources: [source], names: [], mappings: Array(23).fill("").join(";") + ";AAAA" };
      return `x;\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString("base64")}`;
    };
    const fileFor = async (source: string) =>
      (await stackSource(STACK, PAGE, fetching({ [url]: mapWith(source) }).fetchText))?.file;
    expect(await fileFor("App.tsx")).toBe("src/App.tsx");
    expect(await fileFor("/@fs/src/my-app/web/src/App.tsx")).toBe("/src/my-app/web/src/App.tsx");
    expect(await fileFor("file:///src/my-app/src/App.tsx")).toBe("/src/my-app/src/App.tsx");
  });

  it("gives null for a source map that isn't one", async () => {
    const url = `${ORIGIN}/src/App.tsx?t=1700000000000`;
    const broken = `export {};\n//# sourceMappingURL=data:application/json;base64,${Buffer.from("{nope").toString("base64")}`;
    expect(await stackSource(STACK, PAGE, fetching({ [url]: broken }).fetchText)).toBeNull();
  });
});

describe("fetchLimited", () => {
  /** A server that answers `/big` with more than the limit, `/slow` never, and `/ok` with text. */
  async function server() {
    const http = createServer((request, response) => {
      if (request.url === "/slow") return;
      response.writeHead(request.url === "/missing" ? 404 : 200);
      response.end(request.url === "/big" ? "x".repeat(MODULE_LIMIT + 1) : "hello");
    });
    await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
    const { port } = http.address() as AddressInfo;
    return { http, base: `http://127.0.0.1:${port}` };
  }

  it("reads a body, and refuses one too large, missing or too slow", async () => {
    const { http, base } = await server();
    try {
      expect(await fetchLimited(`${base}/ok`)).toBe("hello");
      await expect(fetchLimited(`${base}/big`)).rejects.toThrow("too large");
      await expect(fetchLimited(`${base}/missing`)).rejects.toThrow("404");
      await expect(fetchLimited(`${base}/slow`, 200)).rejects.toThrow();
      await expect(fetchLimited("file:///etc/hosts")).rejects.toThrow("http");
    } finally {
      http.closeAllConnections();
      http.close();
    }
  });
});
