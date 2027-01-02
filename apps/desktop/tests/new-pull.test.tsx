// @vitest-environment jsdom
// New pull request (source/NewPull.tsx): between any two branches, in each repository ticked, with
// what it would bring and a draft from the lead.

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { linesOf, NewPullDialog, type NewPullOptions, type NewPullRepo } from "../src/renderer/source/NewPull";

const PATH = "/api/projects/my-app/new-pull-request";
const commits = (...subjects: string[]) =>
  subjects.map((subject, at) => ({ commit: `${at}a1b2c3`, subject }));
const REPO: NewPullRepo = {
  name: "backend",
  commits: commits("Add the export", "Test the export"),
  count: 2,
  files: 3,
  unpushed: 0,
  push: false,
  pull_request: null,
  blocked: null,
  error: null,
  release: false,
};
const NOTHING = { commits: [], count: 0, files: 0, blocked: "nothing to bring" };
const OPEN = { number: 7, url: "https://github.com/example/my-app/pull/7", state: "open", draft: false };

let options: NewPullOptions;
let get: ReturnType<typeof vi.fn<(query: URLSearchParams) => Promise<unknown>>>;
let post: ReturnType<typeof vi.fn<(body: any) => Promise<unknown>>>;
let draft: ReturnType<typeof vi.fn<(body: any) => Promise<unknown>>>;
let pulls: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<unknown>>>;
const closed = vi.fn();

const optionsOf = (...repos: Partial<NewPullRepo>[]): NewPullOptions => ({
  head: "develop",
  base: "main",
  branches: ["develop", "main", "release/1", "orch/fix-login"],
  bases: ["develop", "main"],
  unfetched: [],
  repos: repos.map((repo) => ({ ...REPO, ...repo })),
});

beforeEach(() => {
  closed.mockClear();
  options = optionsOf({}, { name: "frontend", commits: commits("Add the button"), count: 1, files: 1 });
  get = vi.fn(async () => options);
  post = vi.fn(async () => ({ pull_request: { ...OPEN, opened: true } }));
  draft = vi.fn(async () => ({ title: "Release 2.5", body: "**Added**\n- Export\n" }));
  pulls = vi.fn(async () => ({ ok: true, host: "github.com", pulls: [] }));
  const call = vi.fn(async (method: string, path: string, body?: unknown) => {
    const [route, query] = path.split("?");
    if (method === "GET" && route === PATH) return get(new URLSearchParams(query));
    if (method === "POST" && route === PATH) return post(body);
    if (method === "POST" && route === `${PATH}/draft`) return draft(body);
    throw new Error(`no ${method} ${path}`);
  });
  window.openfleet = { agentd: { call }, git: { pulls } } as unknown as typeof window.openfleet;
});
afterEach(cleanup);

async function open(only?: string) {
  render(<NewPullDialog project="my-app" only={only} onClose={closed} />);
  const dialog = within(screen.getByRole("dialog", { name: "New pull request" }));
  await dialog.findAllByRole("group");
  return dialog;
}
type Dialog = Awaited<ReturnType<typeof open>>;
const send = (dialog: Dialog) =>
  dialog.getByRole("button", { name: /^Open/ }) as HTMLButtonElement;
const tick = (dialog: Dialog, name: string) =>
  dialog.getByRole("checkbox", { name }) as HTMLInputElement;

describe("what it would bring", () => {
  it("shows the branches, and the commits and files of each repository", async () => {
    const dialog = await open();
    expect((dialog.getByRole("combobox", { name: "From branch" }) as HTMLSelectElement).value).toBe("develop");
    expect((dialog.getByRole("combobox", { name: "Into branch" }) as HTMLSelectElement).value).toBe("main");
    expect(dialog.getByRole("group", { name: "backend" }).textContent).toContain("2 commits3 files");
    const brings = within(dialog.getByRole("region", { name: "What it brings" }));
    expect(brings.getByRole("heading").textContent).toBe("What it brings · 3 commits");
    expect(brings.getAllByRole("listitem")).toHaveLength(3);
  });

  it("reads what was last fetched at once, then what the remotes have", async () => {
    await open();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(get.mock.calls.map(([query]) => query.get("fetch"))).toEqual([null, "1"]);
  });

  it("reads again for other branches", async () => {
    const dialog = await open();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await userEvent.selectOptions(dialog.getByRole("combobox", { name: "From branch" }), "release/1");
    await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
    expect(Object.fromEntries(get.mock.calls[2][0])).toEqual({ head: "release/1", base: "main" });
  });

  it("says when it is the release of the branch flow", async () => {
    const dialog = await open();
    expect(dialog.queryByText("Release: your branch flow")).toBeNull();
    cleanup();
    options = optionsOf({ release: true });
    expect((await open()).getByText("Release: your branch flow")).toBeTruthy();
  });

  it("refuses an empty one", async () => {
    options = optionsOf(NOTHING, { ...NOTHING, name: "frontend" });
    const dialog = await open();
    await userEvent.type(dialog.getByRole("textbox", { name: "Title" }), "Release");
    expect(dialog.getByRole("group", { name: "backend" }).textContent).toContain("nothing to bring");
    expect(tick(dialog, "backend").disabled).toBe(true);
    expect(send(dialog).disabled).toBe(true);
    expect(dialog.queryByRole("region", { name: "What it brings" })).toBeNull();
  });

  it("says what stays out, what is open already and what can't be told", async () => {
    options = {
      ...optionsOf(
        { unpushed: 1 },
        { name: "frontend", pull_request: OPEN, blocked: "#7 is open" },
        { name: "admin", error: "`gh` is not installed" },
      ),
      unfetched: ["admin"],
    };
    const dialog = await open();
    expect(dialog.getByRole("group", { name: "backend" }).textContent).toContain("1 commit not pushed, left out");
    expect(dialog.getByRole("group", { name: "frontend" }).textContent).toContain("PR #7 · open");
    const [unfetched, unknown] = dialog.getAllByRole("alert");
    expect(unfetched.textContent).toContain("Couldn't fetch admin");
    expect(unknown.textContent).toBe("`gh` is not installed");
  });

  it("says why the branches can't be read, and tries again", async () => {
    get.mockRejectedValueOnce(new Error("The service is not running"));
    render(<NewPullDialog project="my-app" onClose={closed} />);
    expect((await screen.findByRole("alert")).textContent).toContain("The service is not running");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("group", { name: "backend" })).toBeTruthy();
  });

  it("shares the room of the first commits among the repositories", () => {
    const back = { ...REPO, commits: commits("a", "b", "c", "d") };
    const front = { ...REPO, name: "frontend", commits: commits("e") };
    const subjects = (limit?: number) => linesOf([back, front], limit).map((line) => line.subject);
    expect(subjects(4)).toEqual(["a", "b", "c", "e"]);
    expect(subjects(2)).toEqual(["a", "e"]);
    expect(subjects()).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("opening", () => {
  it("opens one in each repository ticked, and has the list read again", async () => {
    const dialog = await open();
    await userEvent.type(dialog.getByRole("textbox", { name: "Title" }), "Release 2.5");
    await userEvent.click(dialog.getByRole("switch", { name: "Draft" }));
    expect(send(dialog).textContent).toBe("Open 2 pull requests");
    await userEvent.click(send(dialog));
    await waitFor(() => expect(closed).toHaveBeenCalled());
    const asked = { head: "develop", base: "main", title: "Release 2.5", body: "", draft: true };
    expect(post.mock.calls.map(([body]) => body)).toEqual([
      { ...asked, repo: "backend" },
      { ...asked, repo: "frontend" },
    ]);
    expect(pulls).toHaveBeenCalledWith("my-app", "backend", true);
  });

  it("starts with only the repository it was opened in", async () => {
    const dialog = await open("frontend");
    expect(tick(dialog, "backend").checked).toBe(false);
    expect(tick(dialog, "frontend").checked).toBe(true);
    await userEvent.click(tick(dialog, "backend"));
    expect(send(dialog).textContent).toBe("Open 2 pull requests");
  });

  it("names no repository in a folder that is one", async () => {
    options = optionsOf({ name: null });
    const dialog = await open();
    expect(dialog.queryByRole("checkbox")).toBeNull();
    await userEvent.type(dialog.getByRole("textbox", { name: "Title" }), "Release");
    await userEvent.click(send(dialog));
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0][0]).not.toHaveProperty("repo");
  });

  it("stays when one fails, and tries only that one again", async () => {
    post.mockResolvedValueOnce({ pull_request: OPEN }).mockRejectedValueOnce(new Error("`main` is gone"));
    const dialog = await open();
    await userEvent.type(dialog.getByRole("textbox", { name: "Title" }), "Release");
    await userEvent.click(send(dialog));
    expect((await dialog.findByRole("alert")).textContent).toBe("`main` is gone");
    expect(closed).not.toHaveBeenCalled();
    expect(dialog.getByRole("group", { name: "backend" }).textContent).toContain("PR #7 · open");
    await userEvent.click(send(dialog));
    await waitFor(() => expect(closed).toHaveBeenCalled());
    expect(post.mock.calls.map(([body]) => body.repo)).toEqual(["backend", "frontend", "frontend"]);
  });
});

describe("the lead's draft", () => {
  const ask = (dialog: Dialog) =>
    userEvent.click(dialog.getByRole("button", { name: "Draft with Lead" }));

  it("is written only when you ask, from the repositories ticked", async () => {
    const dialog = await open();
    expect(draft).not.toHaveBeenCalled();
    await userEvent.click(tick(dialog, "frontend"));
    await ask(dialog);
    expect(await dialog.findByText("Drafted by Lead from the commits")).toBeTruthy();
    expect(draft).toHaveBeenCalledWith({ head: "develop", base: "main", repos: ["backend"] });
    expect((dialog.getByRole("textbox", { name: "Title" }) as HTMLInputElement).value).toBe("Release 2.5");
    expect(dialog.getByText("Added")).toBeTruthy();
    // It is no longer of what is ticked.
    await userEvent.click(tick(dialog, "frontend"));
    expect(dialog.getByRole("button", { name: "Draft with Lead" })).toBeTruthy();
  });

  it("leaves what you wrote", async () => {
    const dialog = await open();
    await userEvent.type(dialog.getByRole("textbox", { name: "Title" }), "Mine");
    await ask(dialog);
    expect(await dialog.findByText("Added")).toBeTruthy();
    expect((dialog.getByRole("textbox", { name: "Title" }) as HTMLInputElement).value).toBe("Mine");
  });

  it("says why there is none", async () => {
    draft.mockRejectedValue(new Error("claude gave no draft"));
    const dialog = await open();
    await ask(dialog);
    expect((await dialog.findByRole("alert")).textContent).toBe("claude gave no draft");
  });
});
