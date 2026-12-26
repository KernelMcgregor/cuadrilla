// @vitest-environment jsdom

import { noIssues } from "./fixtures/git";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Attachment } from "../src/renderer/session/attachments";
import { Composer } from "../src/renderer/session/Composer";
import { offerAttachment, takeOffered } from "../src/renderer/session/offered";
import { noteSelection } from "../src/renderer/terminal/selection";
import { fakeDictation, type FakeDictation } from "./fixtures/dictation";
import { fakeTerminal, terminalInfo } from "./fixtures/terminal";

const PATCH = [
  "diff --git a/src/login.ts b/src/login.ts",
  "--- a/src/login.ts",
  "+++ b/src/login.ts",
  "@@ -1,2 +1,3 @@",
  " const a = 1;",
  "+const b = 2;",
  "@@ -9,1 +10,1 @@",
  "-old();",
  "+next();",
].join("\n");

let call: ReturnType<typeof vi.fn>;
let sent: ReturnType<typeof vi.fn<() => void>>;
let dictation: FakeDictation;

vi.mock("../src/renderer/dictation/capture", () => ({
  startCapture: async () => ({ stop: () => {} }),
}));

beforeEach(() => {
  call = vi.fn(async (method: string, path: string) => {
    if (method === "POST") return {};
    if (path === "/api/agents/w-3f2a/code/tree") return { files: ["README.md", "src/login.ts"] };
    if (path === "/api/agents/w-3f2a/code/changes") {
      return { files: [{ path: "src/login.ts", status: "M" }, { path: "logo.png", status: "A" }] };
    }
    if (path === "/api/agents/w-3f2a/code/patch?path=src%2Flogin.ts") return { patch: PATCH };
    if (path === "/api/agents/w-3f2a/code/patch?path=logo.png") return { binary: true };
    throw new Error(`unexpected ${path}`);
  });
  sent = vi.fn();
  const terminals = fakeTerminal([
    terminalInfo("t-other", { agentId: "lead-1a2b" }),
    terminalInfo("t-1", { agentId: "w-3f2a" }),
  ]);
  window.openfleet = {
    dictation: (dictation = fakeDictation()).api,
    issues: noIssues(),
    agentd: { call: call as unknown as typeof window.openfleet.agentd.call },
    terminal: terminals.api,
  } as unknown as typeof window.openfleet;
  noteSelection("t-1", "");
  noteSelection("t-other", "");
});

afterEach(cleanup);

function compose() {
  render(<Composer agentId="w-3f2a" agentName="tests" onSent={sent} />);
  return {
    box: screen.getByRole("textbox", { name: "Message to tests" }) as HTMLTextAreaElement,
    queue: async () => {
      await userEvent.click(screen.getByRole("button", { name: "Attach" }));
      await userEvent.click(screen.getByRole("menuitem", { name: "Queue for its next turn" }));
    },
    now: screen.getByRole("button", { name: "Send now" }) as HTMLButtonElement,
  };
}

describe("Composer", () => {
  it("can't send an empty message", async () => {
    const { box, now } = compose();
    await userEvent.setup().type(box, "   ");
    expect(now.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(now);
    await userEvent.click(screen.getByRole("button", { name: "Attach" }));
    expect(screen.queryByRole("menuitem", { name: /^Queue/ })).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });

  it("queues a message for the next turn", async () => {
    const { box, queue } = compose();
    const user = userEvent.setup();
    await user.type(box, "use the v2 API");
    await queue();
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/w-3f2a/inbox", {
      message: "use the v2 API",
    });
    expect(box.value).toBe("");
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("sends a message now, which starts a turn", async () => {
    const { box, now } = compose();
    const user = userEvent.setup();
    await user.type(box, "add a logout button");
    await user.click(now);
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/w-3f2a/messages", {
      message: "add a logout button",
    });
    expect(box.value).toBe("");
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("sends with Enter; Shift+Enter is a new line", async () => {
    const { box } = compose();
    const user = userEvent.setup();
    await user.type(box, "one{Shift>}{Enter}{/Shift}two");
    expect(call).not.toHaveBeenCalled();
    await user.type(box, "{Enter}");
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/w-3f2a/messages", {
      message: "one\ntwo",
    });
  });

  it("keeps the text and says why when agentd refuses", async () => {
    call.mockRejectedValueOnce(new Error("'message' is required"));
    const { box, queue } = compose();
    const user = userEvent.setup();
    await user.type(box, "hello");
    await queue();
    expect((await screen.findByRole("alert")).textContent).toBe("'message' is required");
    expect(box.value).toBe("hello");
    expect(sent).not.toHaveBeenCalled();
  });

  it("attaches a file of the agent's worktree", async () => {
    const { box, queue } = compose();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Attach" }));
    await user.click(screen.getByRole("menuitem", { name: "File…" }));
    const picker = await screen.findByRole("group", { name: "Attach a file" });
    const path = within(picker).getByRole("combobox", { name: "File" });
    await user.type(path, "nope.md");
    await user.click(within(picker).getByRole("button", { name: "Attach" }));
    expect(within(picker).getByRole("alert").textContent).toBe("nope.md is not a file of its worktree.");
    await user.clear(path);
    await user.type(path, "src/login.ts");
    await user.click(within(picker).getByRole("button", { name: "Attach" }));
    expect(screen.queryByRole("group", { name: "Attach a file" })).toBeNull();

    const chips = screen.getByRole("list", { name: "Attachments" });
    expect(within(chips).getByText("src/login.ts")).toBeTruthy();
    // Attachments alone can be sent.
    await user.type(box, "read this");
    await queue();
    expect(call).toHaveBeenLastCalledWith("POST", "/api/agents/w-3f2a/inbox", {
      message: "read this\n\nAttached file: `src/login.ts` (in your worktree)",
    });
    expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
  });

  it("attaches the text selected in the agent's terminal", async () => {
    noteSelection("t-other", "not this agent's");
    const { now } = compose();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Attach" }));
    await user.click(screen.getByRole("menuitem", { name: "Terminal selection" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Select text in one of tests's terminals first.",
    );

    noteSelection("t-1", "$ npm test\n1 failed");
    await user.click(screen.getByRole("button", { name: "Attach" }));
    await user.click(screen.getByRole("menuitem", { name: "Terminal selection" }));
    expect(await screen.findByText("Terminal selection (2 lines)")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(now);
    expect(call).toHaveBeenLastCalledWith("POST", "/api/agents/w-3f2a/messages", {
      message: "Selected in your terminal:\n```\n$ npm test\n1 failed\n```",
    });
  });

  it("attaches one hunk of the agent's changes", async () => {
    const { queue } = compose();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Attach" }));
    await user.click(screen.getByRole("menuitem", { name: "Change hunk…" }));
    const picker = await screen.findByRole("group", { name: "Attach a change" });
    const file = within(picker).getByRole("combobox", { name: "Changed file" });

    await user.selectOptions(file, "logo.png");
    expect(await within(picker).findByText("No hunk to attach: binary, too large or empty.")).toBeTruthy();

    await user.selectOptions(file, "src/login.ts");
    await user.click(await within(picker).findByRole("button", { name: "Attach @@ -9,1 +10,1 @@" }));
    expect(screen.queryByRole("group", { name: "Attach a change" })).toBeNull();
    expect(screen.getByText("src/login.ts @@ -9,1 +10,1 @@")).toBeTruthy();

    await queue();
    expect(call).toHaveBeenLastCalledWith("POST", "/api/agents/w-3f2a/inbox", {
      message: "A hunk of your changes in `src/login.ts`:\n```diff\n@@ -9,1 +10,1 @@\n-old();\n+next();\n```",
    });
  });

  it("removes an attachment", async () => {
    noteSelection("t-1", "x");
    const { now } = compose();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Attach" }));
    await user.click(screen.getByRole("menuitem", { name: "Terminal selection" }));
    await user.click(await screen.findByRole("button", { name: "Remove Terminal selection (1 line)" }));
    expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
    expect(now.getAttribute("aria-disabled")).toBe("true");
  });

  it("keeps the attachments when agentd refuses", async () => {
    noteSelection("t-1", "x");
    const { queue } = compose();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Attach" }));
    await user.click(screen.getByRole("menuitem", { name: "Terminal selection" }));
    call.mockRejectedValueOnce(new Error("no agent w-3f2a"));
    await queue();
    expect((await screen.findByRole("alert")).textContent).toBe("no agent w-3f2a");
    expect(screen.getByRole("list", { name: "Attachments" })).toBeTruthy();
  });

  it("takes the elements the preview offers its agent, before it opens and after", async () => {
    const element = (selector: string): Attachment => ({
      kind: "element",
      url: "http://localhost:3000/",
      tag: "button",
      selector,
      text: "",
      html: "<button></button>",
      styles: {},
      box: { x: 0, y: 0, width: 10, height: 10 },
      source: null,
      components: [],
      screenshot: null,
    });
    offerAttachment("w-3f2a", element("main > button"));
    offerAttachment("lead-1a2b", element("not > this > agent"));
    const { now } = compose();
    expect(screen.getByText("<button> main > button")).toBeTruthy();
    act(() => offerAttachment("w-3f2a", element("nav > button")));
    expect(screen.getByText("<button> nav > button")).toBeTruthy();
    expect(screen.queryByText(/not > this > agent/)).toBeNull();
    // Taken: they don't come again.
    expect(takeOffered("w-3f2a")).toEqual([]);
    expect(takeOffered("lead-1a2b")).toHaveLength(1);

    await userEvent.setup().click(now);
    const sent = call.mock.lastCall?.[2] as { message: string };
    expect(sent.message).toContain("Selector: `main > button`");
    expect(sent.message).toContain("Selector: `nav > button`");
  });

  it("takes dictation after what it holds, and sends only once the dictation has ended", async () => {
    const { box, now } = compose();
    const user = userEvent.setup();
    await user.type(box, "Please");
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    await screen.findByRole("button", { name: "Stop dictating" });
    act(() => dictation.hear("fix the login"));
    expect(box.value).toBe("Please fix the login");
    expect(box.readOnly).toBe(true);
    expect(now.getAttribute("aria-disabled")).toBe("true");
    box.focus();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(call).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Stop dictating" }));
    act(() => dictation.end());
    expect(box.readOnly).toBe(false);
    await user.click(now);
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/w-3f2a/messages", {
      message: "Please fix the login",
    });
  });
});
