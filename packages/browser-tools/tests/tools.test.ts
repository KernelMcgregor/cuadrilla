import { describe, expect, it } from "vitest";

import { CONSOLE_LIMIT, outline } from "../src/cdp";
import { callTool, UNTRUSTED } from "../src/tools";
import { ALICE, BOB, FakeHost } from "./fakes";

const textOf = (result: { content: { type: string; text?: string }[] }) =>
  result.content.map((part) => part.text ?? "").join("\n");

// A square element at (10, 20)-(30, 40): its middle is (20, 30).
const QUAD = { quads: [[10, 20, 30, 20, 30, 40, 10, 40]] };

describe("consent", () => {
  it("lists only the caller's pages and the ones shared with it", async () => {
    const host = new FakeHost();
    host.add(ALICE.agent, "http://localhost:3000/");
    host.add(BOB.agent, "http://localhost:3001/");
    host.add(null, "http://localhost:4000/", [ALICE.agent]);
    host.add(null, "https://mail.example.com/");
    const listed = textOf(await callTool(host, ALICE, "list_pages", {}));
    expect(listed).toContain("p1  http://localhost:3000/");
    expect(listed).toContain("(you opened it)");
    expect(listed).toContain("p3  http://localhost:4000/");
    expect(listed).toContain("(shared with you by the user)");
    expect(listed).not.toContain("3001");
    expect(listed).not.toContain("mail.example.com");
  });

  it("refuses every tool on a page that isn't shared with the caller", async () => {
    const host = new FakeHost();
    const yours = host.add(null, "https://mail.example.com/");
    for (const tool of ["read_page", "screenshot_page", "click", "read_console"]) {
      const result = await callTool(host, ALICE, tool, { page: yours.info.id, ref: "e1" });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe("page p1 is not shared with you");
    }
    expect(yours.cdp.sent).toEqual([]);
  });
});

describe("open_page", () => {
  it("opens in the caller's worktree and turns on the domains the tools read", async () => {
    const host = new FakeHost();
    const result = await callTool(host, ALICE, "open_page", { url: "http://localhost:3000/" });
    expect(textOf(result)).toBe("Opened p1: http://localhost:3000/");
    expect(host.opened).toEqual([{ caller: ALICE, url: "http://localhost:3000/" }]);
    expect(host.pages[0].cdp.methods()).toEqual([
      "Page.enable",
      "Runtime.enable",
      "Log.enable",
      "DOM.enable",
    ]);
  });

  it("reports what the host refuses", async () => {
    const result = await callTool(new FakeHost(), ALICE, "open_page", { url: "file:///etc" });
    expect(result).toEqual({
      content: [{ type: "text", text: "the preview opens only http and https URLs" }],
      isError: true,
    });
  });

  it("needs a URL", async () => {
    const result = await callTool(new FakeHost(), ALICE, "open_page", {});
    expect(textOf(result)).toBe("url must be a string");
  });
});

describe("read_page", () => {
  it("gives the URL, the title and the outline, as untrusted data", async () => {
    const host = new FakeHost();
    const page = host.add(ALICE.agent, "http://localhost:3000/login");
    page.cdp.answers["Accessibility.getFullAXTree"] = {
      nodes: [
        { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Log in" }, childIds: ["2"] },
        { nodeId: "2", role: { value: "generic" }, childIds: ["3", "4"] },
        {
          nodeId: "3",
          role: { value: "textbox" },
          name: { value: "Email" },
          value: { value: "a@b.c" },
          backendDOMNodeId: 7,
        },
        { nodeId: "4", role: { value: "button" }, name: { value: "Sign in" }, backendDOMNodeId: 9 },
      ],
    };
    const text = textOf(await callTool(host, ALICE, "read_page", { page: "p1" }));
    expect(text).toBe(
      [
        UNTRUSTED,
        "URL: http://localhost:3000/login",
        "Title: my-app",
        "",
        '- RootWebArea "Log in"',
        '  - textbox "Email" value="a@b.c" [ref=e7]',
        '  - button "Sign in" [ref=e9]',
      ].join("\n"),
    );
  });

  it("says when a dialog blocks the page", async () => {
    const host = new FakeHost();
    const page = host.add(ALICE.agent, "http://localhost:3000/");
    page.cdp.emit("Page.javascriptDialogOpening", { type: "confirm", message: "Delete?" });
    const text = textOf(await callTool(host, ALICE, "read_page", { page: "p1" }));
    expect(text).toContain('A confirm dialog is open: "Delete?"');
    expect(page.cdp.methods()).not.toContain("Accessibility.getFullAXTree");
  });
});

describe("outline", () => {
  it("cuts a long outline and says so", () => {
    const nodes = [{ nodeId: "1", role: { value: "button" }, name: { value: "x".repeat(50) } }];
    expect(outline(nodes, 20)).toMatch(/^- button "x+\n… \(cut at 20 characters\)$/);
  });
});

describe("screenshot_page", () => {
  it("returns the PNG", async () => {
    const host = new FakeHost();
    const page = host.add(ALICE.agent, "http://localhost:3000/");
    page.cdp.answers["Page.captureScreenshot"] = { data: "iVBORw0KGgo=" };
    const result = await callTool(host, ALICE, "screenshot_page", { page: "p1" });
    expect(result.content).toEqual([{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }]);
    expect(page.cdp.sent.at(-1)).toEqual({
      method: "Page.captureScreenshot",
      params: { format: "png" },
    });
  });

  it("fails when the page gives nothing", async () => {
    const host = new FakeHost();
    host.add(ALICE.agent, "http://localhost:3000/");
    const result = await callTool(host, ALICE, "screenshot_page", { page: "p1" });
    expect(result.isError).toBe(true);
  });
});

describe("click, hover and type", () => {
  it("clicks the middle of a ref'd element", async () => {
    const host = new FakeHost();
    const page = host.add(ALICE.agent, "http://localhost:3000/");
    page.cdp.answers["DOM.getContentQuads"] = QUAD;
    expect(textOf(await callTool(host, ALICE, "click", { page: "p1", ref: "e9" }))).toBe("Clicked.");
    const mouse = page.cdp.sent.filter(({ method }) => method === "Input.dispatchMouseEvent");
    expect(mouse.map(({ params }) => params?.type)).toEqual([
      "mouseMoved",
      "mousePressed",
      "mouseReleased",
    ]);
    expect(mouse[1].params).toMatchObject({ x: 20, y: 30, button: "left", clickCount: 1 });
    expect(page.cdp.sent.find(({ method }) => method === "DOM.scrollIntoViewIfNeeded")?.params).toEqual(
      { backendNodeId: 9 },
    );
  });

  it("hovers by CSS selector", async () => {
    const host = new FakeHost();
    const page = host.add(ALICE.agent, "http://localhost:3000/");
    page.cdp.answers["DOM.getDocument"] = { root: { nodeId: 1 } };
    page.cdp.answers["DOM.querySelector"] = { nodeId: 5 };
    page.cdp.answers["DOM.getContentQuads"] = QUAD;
    await callTool(host, ALICE, "hover", { page: "p1", selector: "nav a" });
    expect(page.cdp.sent.find(({ method }) => method === "DOM.querySelector")?.params).toEqual({
      nodeId: 1,
      selector: "nav a",
    });
    const mouse = page.cdp.sent.filter(({ method }) => method === "Input.dispatchMouseEvent");
    expect(mouse.map(({ params }) => params?.type)).toEqual(["mouseMoved"]);
  });

  it("says when no element matches, or none is named", async () => {
    const host = new FakeHost();
    const page = host.add(ALICE.agent, "http://localhost:3000/");
    page.cdp.answers["DOM.getDocument"] = { root: { nodeId: 1 } };
    page.cdp.answers["DOM.querySelector"] = { nodeId: 0 };
    expect(textOf(await callTool(host, ALICE, "click", { page: "p1", selector: "#nope" }))).toBe(
      "no element matches #nope",
    );
    expect(textOf(await callTool(host, ALICE, "click", { page: "p1" }))).toBe(
      "name the element: a ref from read_page, or a CSS selector",
    );
    expect(textOf(await callTool(host, ALICE, "click", { page: "p1", ref: "7" }))).toBe(
      "not a ref from read_page: 7",
    );
  });

  it("types, clearing first and submitting after", async () => {
    const host = new FakeHost();
    const page = host.add(ALICE.agent, "http://localhost:3000/");
    page.cdp.answers["DOM.resolveNode"] = { object: { objectId: "o1" } };
    const result = await callTool(host, ALICE, "type", {
      page: "p1",
      ref: "e7",
      text: "a@b.c",
      clear: true,
      submit: true,
    });
    expect(textOf(result)).toBe("Typed and submitted.");
    const after = page.cdp.methods().slice(4); // after the four enables
    expect(after).toEqual([
      "DOM.focus",
      "DOM.resolveNode",
      "Runtime.callFunctionOn",
      "Input.insertText",
      "Input.dispatchKeyEvent",
      "Input.dispatchKeyEvent",
    ]);
    expect(page.cdp.sent.find(({ method }) => method === "Input.insertText")?.params).toEqual({
      text: "a@b.c",
    });
  });
});

describe("dialogs and the console", () => {
  it("answers an open prompt", async () => {
    const host = new FakeHost();
    const page = host.add(ALICE.agent, "http://localhost:3000/");
    expect(
      textOf(await callTool(host, ALICE, "handle_dialog", { page: "p1", accept: true })),
    ).toBe("no dialog is open on this page");
    page.cdp.emit("Page.javascriptDialogOpening", { type: "prompt", message: "Name?" });
    const result = await callTool(host, ALICE, "handle_dialog", {
      page: "p1",
      accept: true,
      text: "my-app",
    });
    expect(textOf(result)).toBe("Accepted.");
    expect(page.cdp.sent.at(-1)).toEqual({
      method: "Page.handleJavaScriptDialog",
      params: { accept: true, promptText: "my-app" },
    });
    expect(page.state.dialog).toBeNull();
  });

  it("reads console calls, exceptions and log entries, and clears them", async () => {
    const host = new FakeHost();
    const page = host.add(ALICE.agent, "http://localhost:3000/");
    page.cdp.emit("Runtime.consoleAPICalled", {
      type: "error",
      args: [{ type: "string", value: "failed:" }, { type: "number", value: 404 }],
    });
    page.cdp.emit("Runtime.exceptionThrown", {
      exceptionDetails: { text: "Uncaught", exception: { description: "TypeError: x is undefined" } },
    });
    page.cdp.emit("Log.entryAdded", {
      entry: { level: "warning", text: "slow", url: "http://localhost:3000/app.js" },
    });
    const text = textOf(await callTool(host, ALICE, "read_console", { page: "p1", clear: true }));
    expect(text).toBe(
      [
        UNTRUSTED,
        "[error] failed: 404",
        "[exception] TypeError: x is undefined",
        "[warning] slow (http://localhost:3000/app.js)",
      ].join("\n"),
    );
    expect(textOf(await callTool(host, ALICE, "read_console", { page: "p1" }))).toBe(
      "The console is empty.",
    );
  });

  it("keeps the newest entries only", () => {
    const host = new FakeHost();
    const page = host.add(ALICE.agent, "http://localhost:3000/");
    for (let i = 0; i < CONSOLE_LIMIT + 5; i++) {
      page.cdp.emit("Runtime.consoleAPICalled", { type: "log", args: [{ value: `${i}` }] });
    }
    expect(page.state.console).toHaveLength(CONSOLE_LIMIT);
    expect(page.state.console[0].text).toBe("5");
  });
});

describe("navigate_page", () => {
  it("loads through the host", async () => {
    const host = new FakeHost();
    host.add(ALICE.agent, "http://localhost:3000/");
    const result = await callTool(host, ALICE, "navigate_page", {
      page: "p1",
      url: "http://localhost:3000/login",
    });
    expect(textOf(result)).toBe("Loaded http://localhost:3000/login");
  });
});
