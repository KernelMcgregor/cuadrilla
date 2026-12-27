// @vitest-environment jsdom
// Open PR (chats/OpenPull.tsx): when the header has the button, what it says once a pull request is
// open, and the dialog that opens one in each repository picked.

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ListedChat } from "../src/renderer/chats/list";
import { OpenPull, type Drafts, type RepoDraft } from "../src/renderer/chats/OpenPull";
import { RevealContext } from "../src/renderer/layout/reveal";

const CHAT: ListedChat = {
  id: "lead-1a2b",
  title: "Export invoices",
  state: "in_review",
  workflow: null,
  branch: "chat/invoices",
};
const PATH = "/api/projects/my-app/chats/lead-1a2b/pull-request";
const REPO: RepoDraft = {
  name: null,
  branch: "chat/invoices",
  base: "next",
  branches: ["main", "next"],
  files: 3,
  added: 103,
  removed: 2,
  commits: 2,
  uncommitted: 0,
  pull_request: null,
  blocked: null,
};
const OPEN = { number: 7, url: "https://github.com/example/my-app/pull/7", state: "open", draft: false };

let drafts: Drafts;
let post: ReturnType<typeof vi.fn<(body: any) => Promise<unknown>>>;
let reveal: ReturnType<typeof vi.fn<(tab: string) => void>>;

const draftOf = (...repos: Partial<RepoDraft>[]): Drafts => ({
  title: "Export invoices",
  body: "Adds **Export**.\n",
  repos: repos.map((repo) => ({ ...REPO, ...repo })),
});

beforeEach(() => {
  drafts = draftOf({});
  post = vi.fn(async () => ({ pull_request: { ...OPEN, opened: true } }));
  reveal = vi.fn();
  const call = vi.fn(async (method: string, path: string, body?: unknown) => {
    expect(path).toBe(PATH);
    return method === "GET" ? drafts : post(body);
  });
  window.openfleet = { agentd: { call } } as unknown as typeof window.openfleet;
});
afterEach(cleanup);

const show = () =>
  render(
    <RevealContext.Provider value={reveal}>
      <OpenPull chat={CHAT} project="my-app" />
    </RevealContext.Provider>,
  );
async function open() {
  show();
  await userEvent.click(await screen.findByRole("button", { name: "Open PR" }));
  return within(screen.getByRole("dialog", { name: "Open pull request" }));
}

describe("the button", () => {
  it.each([
    ["the chat changed nothing", {}, 0],
    ["there is nothing on the branch", { commits: 0 }, 1],
    ["the repository has no remote", { base: null, branches: [], blocked: "no remote" }, 1],
  ])("is not there when %s", async (_why, repo, count) => {
    drafts = draftOf(...Array.from({ length: count }, () => repo));
    show();
    await waitFor(() => expect(window.openfleet.agentd.call).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    ["PR #7 · open", [{ pull_request: OPEN }]],
    ["PR · open", [{ pull_request: { ...OPEN, number: null as number | null } }]],
    ["PR #7 · draft", [{ pull_request: { ...OPEN, draft: true } }]],
    ["PR #7 · merged", [{ pull_request: { ...OPEN, state: "merged" } }]],
    [
      "PR #7, #9 · open",
      [
        { name: "backend", pull_request: OPEN },
        { name: "frontend", pull_request: { ...OPEN, number: 9 } },
      ],
    ],
    [
      "PR #7 merged, #9 open",
      [
        { name: "backend", pull_request: { ...OPEN, state: "merged" } },
        { name: "frontend", pull_request: { ...OPEN, number: 9 } },
      ],
    ],
  ])("becomes %s, and shows its tab", async (name, repos) => {
    drafts = draftOf(...repos);
    show();
    await userEvent.click(await screen.findByRole("button", { name }));
    expect(reveal).toHaveBeenCalledWith("pr");
  });

  it("offers another once the last was closed", async () => {
    drafts = draftOf({ pull_request: { ...OPEN, state: "closed" } });
    show();
    expect(await screen.findByRole("button", { name: "Open PR" })).toBeTruthy();
  });
});

describe("the dialog", () => {
  it("opens this branch into the base, with what you made of the draft", async () => {
    const dialog = await open();
    expect(dialog.getByText("3 files · +103 −2")).toBeTruthy();
    expect(dialog.queryByRole("checkbox")).toBeNull(); // the only repository
    expect((dialog.getByLabelText("Base branch") as HTMLSelectElement).value).toBe("next");
    await userEvent.selectOptions(dialog.getByLabelText("Base branch"), "main");
    await userEvent.type(dialog.getByLabelText("Title"), " to CSV");

    // The description is drawn as Markdown until you edit it.
    expect(dialog.getByText("Export").tagName).toBe("STRONG");
    await userEvent.click(dialog.getByRole("button", { name: "Edit description" }));
    const body = dialog.getByRole("textbox", { name: "Description" });
    await userEvent.clear(body);
    await userEvent.type(body, "Why.{Escape}");
    expect(dialog.getByText("Why.").tagName).toBe("P"); // Escape ends the edit, not the dialog

    await userEvent.click(dialog.getByRole("switch", { name: "Draft" }));
    drafts = draftOf({ pull_request: { ...OPEN, draft: true } });
    await userEvent.click(dialog.getByRole("button", { name: "Open pull request" }));
    expect(post).toHaveBeenCalledWith({
      base: "main",
      title: "Export invoices to CSV",
      body: "Why.",
      draft: true,
    });
    const button = await screen.findByRole("button", { name: "PR #7 · draft" });
    expect(document.activeElement).toBe(button);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens one for each repository picked", async () => {
    drafts = draftOf({ name: "backend" }, { name: "frontend", base: "main", files: 1 });
    const dialog = await open();
    expect(dialog.getByRole("button", { name: "Open 2 pull requests" })).toBeTruthy();
    await userEvent.click(dialog.getByRole("checkbox", { name: "backend" }));
    await userEvent.click(dialog.getByRole("button", { name: "Open pull request" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][0]).toMatchObject({ repo: "frontend", base: "main", draft: false });
  });

  it("keeps the one that failed, with why, and never opens the other twice", async () => {
    drafts = draftOf({ name: "backend" }, { name: "frontend" });
    post.mockImplementation(async ({ repo }: { repo: string }) => {
      if (repo === "frontend" && post.mock.calls.length < 3) throw new Error("the push was refused");
      return { pull_request: { ...OPEN, opened: true } };
    });
    const dialog = await open();
    await userEvent.click(dialog.getByRole("button", { name: "Open 2 pull requests" }));
    expect((await dialog.findByRole("alert")).textContent).toBe("the push was refused");
    expect(dialog.getByText("PR #7 · open")).toBeTruthy();
    expect(document.activeElement).toBe(dialog.getByLabelText("Title")); // Escape still works
    await userEvent.click(dialog.getByRole("button", { name: "Open pull request" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(post.mock.calls.map(([body]) => body.repo)).toEqual(["backend", "frontend", "frontend"]);
  });

  it("says what stays out, and why none can be opened", async () => {
    drafts = draftOf({ commits: 0, uncommitted: 2, blocked: "nothing is committed yet" });
    const dialog = await open();
    expect(dialog.getByText(/2 not committed/)).toBeTruthy();
    expect(dialog.getByRole("alert").textContent).toBe("nothing is committed yet");
    expect(dialog.getByRole("button", { name: "Open pull request" })).toHaveProperty("disabled", true);
  });
});
