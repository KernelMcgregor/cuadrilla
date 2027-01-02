// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { actionCard } from "../src/renderer/chat/ActionCard";
import { closeNewChat, newChatShown } from "../src/renderer/chats/newChatStore";
import { RevealContext } from "../src/renderer/layout/reveal";
import { selectAgent, selectedAgent } from "../src/renderer/session/selection";
import type { DecisionView, IssueAction } from "../src/renderer/tasks/state";
import { live } from "./fixtures/live";

const CARD: IssueAction = {
  action: "create",
  heading: "New issue",
  confirm: "File it",
  asks: "Your profile asks before something is posted as you.",
  where: {
    source: "github",
    name: "backend",
    host: "GitHub",
    at: "github.com/my-org/backend",
    public: true,
    labels: ["bug", "area: export"],
  },
  issue: null,
  title: "CSV export times out",
  body: "### Where\n`csv.py:41` reads every invoice",
  labels: ["bug"],
  unlabel: [],
  issues: [],
  version: "a1b2",
};
const FILED = { label: "backend#12", title: "CSV export times out", url: null, source: "github", key: "12", repo: "backend" };

let call: ReturnType<typeof vi.fn>;
let get: ReturnType<typeof vi.fn>;
let link: ReturnType<typeof vi.fn>;
/** What was filed. */
let done: object[];
const reveal = vi.fn();

beforeEach(() => {
  done = [FILED];
  get = vi.fn(async () => ({ key: "12", title: "CSV export times out", body: "As posted", labels: ["bug"], url: null }));
  link = vi.fn(async () => null);
  call = vi.fn(async (_method: string, path: string) => {
    if (path.endsWith("/draft")) return { version: "c3d4" };
    if (path.endsWith("/answer")) return { decision: { id: 8, candidate: { ...CARD, done } } };
    if (path.startsWith("/api/workflows")) return { workflows: [{ name: "debug", description: "Debug" }] };
    return { chat: { id: "new-chat-9f" } };
  });
  window.openfleet = {
    agentd: { current: async () => live([]), onState: () => () => {}, call },
    service: { status: async () => ({ state: "running" }), onStatus: () => () => {} },
    issues: { get, link },
  } as unknown as typeof window.openfleet;
});
afterEach(() => {
  cleanup();
  selectAgent("");
  closeNewChat();
  vi.clearAllMocks();
});

function shown(change: Partial<IssueAction> = {}) {
  const candidate = { ...CARD, ...change };
  const decision = { id: 8, agent_id: "lead-1a2b", kind: "issue_action", candidate } as DecisionView;
  render(<RevealContext.Provider value={reveal}>{actionCard(decision)}</RevealContext.Provider>);
  return within(screen.getByRole("region", { name: candidate.heading }));
}
const press = (card: ReturnType<typeof shown>, name: string) => userEvent.click(card.getByRole("button", { name }));
const posts = () => call.mock.calls.filter(([, path]) => path.startsWith("/api/decisions/"));

describe("an issue's card", () => {
  it("says where it goes, who reads it there, and the draft as Markdown", () => {
    const card = shown();
    expect(card.getByText("backend").parentElement?.textContent).toContain("backend on GitHub public");
    expect(card.getByText("backend").parentElement?.title).toBe("github.com/my-org/backend");
    expect((card.getByRole("textbox", { name: "Title" }) as HTMLTextAreaElement).value).toBe("CSV export times out");
    expect(card.getByRole("heading", { name: "Where" })).toBeTruthy();
    expect(card.getByText("It’s posted as you.")).toBeTruthy();
  });

  it("files it as it stands, once", async () => {
    const card = shown();
    await press(card, "File it");
    expect(posts()).toEqual([["POST", "/api/decisions/8/answer", { answer: "File it", version: "a1b2" }]]);
    for (const button of card.getAllByRole("button")) expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps what you changed first, and confirms that", async () => {
    const card = shown();
    await userEvent.type(card.getByRole("textbox", { name: "Title" }), " above{Enter} 10,000");
    await press(card, "Edit the text");
    const text = card.getByRole("textbox", { name: "Text" });
    await userEvent.clear(text);
    await userEvent.type(text, "Shorter");
    await press(card, "Change the labels");
    await userEvent.click(card.getByRole("menuitemcheckbox", { name: "area: export" }));
    await press(card, "File it");
    expect(posts()).toEqual([
      [
        "POST",
        "/api/decisions/8/draft",
        { title: "CSV export times out above 10,000", body: "Shorter", labels: ["bug", "area: export"], version: "a1b2" },
      ],
      ["POST", "/api/decisions/8/answer", { answer: "File it", version: "c3d4" }],
    ]);
  });

  it("keeps your changes when it can't be filed, and says why", async () => {
    const card = shown();
    await userEvent.type(card.getByRole("textbox", { name: "Title" }), "!");
    call.mockRejectedValueOnce(new Error("The issue changed: look again."));
    await press(card, "File it");
    expect((await card.findByRole("alert")).textContent).toContain("look again");
    expect((card.getByRole("textbox", { name: "Title" }) as HTMLTextAreaElement).value).toBe("CSV export times out!");
    expect((card.getByRole("button", { name: "File it" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("files nothing without a title", async () => {
    const card = shown();
    await userEvent.clear(card.getByRole("textbox", { name: "Title" }));
    expect((card.getByRole("button", { name: "File it" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("cancels without keeping the changes", async () => {
    const card = shown();
    await userEvent.type(card.getByRole("textbox", { name: "Title" }), "!");
    await press(card, "Cancel");
    expect(posts()).toEqual([["POST", "/api/decisions/8/answer", { answer: "Cancel", version: "a1b2" }]]);
  });

  it("starts a chat on what was filed, on Debug for a bug", async () => {
    await press(shown(), "File it and start a chat");
    await waitFor(() => expect(selectedAgent()).toBe("new-chat-9f"));
    const [, , body] = call.mock.calls.find(([, path]) => path.endsWith("/chats"))!;
    expect(body).toMatchObject({ workflow: "debug", message: expect.stringContaining("As posted") });
    expect(link).toHaveBeenCalledWith("github", "12", "new-chat-9f", "backend");
    expect(reveal).toHaveBeenCalledWith("chat");
  });

  it("opens New chat on the issue when its chat can't start, as the card is gone", async () => {
    const plain = call.getMockImplementation() as (method: string, path: string) => unknown;
    call.mockImplementation(async (method: string, path: string) => {
      if (path.endsWith("/answer")) cleanup(); // it leaves with its decision
      if (path.endsWith("/chats")) throw new Error("No program can run.");
      return plain(method, path);
    });
    await press(shown(), "File it and start a chat");
    await waitFor(() => expect(newChatShown()?.issue).toMatchObject({ key: "12", source: "github", repo: "backend" }));
    expect(newChatShown()).toMatchObject({
      workflow: "debug",
      error: "backend#12 is filed, but its chat didn’t start: No program can run.",
    });
    expect(reveal).toHaveBeenCalledWith("chat");
  });

  it("hides nothing that is posted", () => {
    const card = shown({ body: "See this\n\n[//]: # (a hidden note)\n\n<!-- and this -->" });
    expect(card.getByText(/a hidden note/)).toBeTruthy();
    expect(card.getByText(/and this/)).toBeTruthy();
  });

  it("starts no chat when nothing was filed", async () => {
    done = [];
    await press(shown(), "File it and start a chat");
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(call.mock.calls.some(([, path]) => path.endsWith("/chats"))).toBe(false);
  });

  it("shows each issue of an epic, to change too", async () => {
    const part = { title: "Stream it", body: "Row by row", labels: [], blocked_by: [] };
    const card = shown({
      heading: "New epic with 2 issues",
      confirm: "File them",
      issues: [part, { ...part, title: "Progress", body: "Show it", blocked_by: [1] }],
    });
    expect(card.queryByRole("button", { name: /start a chat/ })).toBeNull();
    expect(card.getByText(/Progress/, { selector: "summary" }).textContent).toBe("2. Progress after 1");
    await userEvent.click(card.getByText(/Progress/, { selector: "summary" }));
    await userEvent.type(card.getByRole("textbox", { name: "Title of issue 2" }), " bar");
    await press(card, "File them");
    expect(posts()[0][2]).toMatchObject({ issues: [part, { title: "Progress bar", blocked_by: [1] }] });
  });

  it("shows only what a comment has, and the issue it is on", () => {
    const issue = { label: "#12", title: "Login fails", body: "", labels: [], state: "open", url: null };
    const card = shown({ action: "comment", heading: "Comment on #12", confirm: "Comment", issue, title: null, labels: [] });
    expect(card.getByText("#12 Login fails")).toBeTruthy();
    expect(card.queryByRole("textbox", { name: "Title" })).toBeNull();
    expect(card.queryByText("Labels")).toBeNull();
    expect(card.queryByRole("button", { name: /start a chat/ })).toBeNull();
  });

  it("takes any label where the source has no list", async () => {
    const card = shown({ where: { ...CARD.where, source: "local", host: "This project", labels: null, public: null } });
    expect(card.getByText("It stays in this project.")).toBeTruthy();
    await press(card, "Change the labels");
    await userEvent.type(card.getByRole("textbox", { name: "Labels, with commas between" }), ", export{Enter}");
    await press(card, "File it");
    expect(posts()[0][2]).toMatchObject({ labels: ["bug", "export"] });
  });
});
