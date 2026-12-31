// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReviewRequestsResult, StartReviewResult } from "../src/main/reviews";
import type { ServiceStatus } from "../src/main/service";
import { PullPanel } from "../src/renderer/pr/PullPanel";
import { onSelectAgent } from "../src/renderer/session/selection";
import type { LiveState } from "../src/renderer/tasks/state";
import { fakeDiagram } from "./fixtures/diagram";
import { fakeDictation } from "./fixtures/dictation";
import { fakeFolder } from "./fixtures/folder";
import { noGit, noIssues } from "./fixtures/git";
import { agent, live } from "./fixtures/live";
import { fakePreview } from "./fixtures/preview";
import { fakeTerminal } from "./fixtures/terminal";
import { noRelease } from "./fixtures/release";
import { noForge } from "./fixtures/signIn";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

const REQUESTS: Extract<ReviewRequestsResult, { ok: true }> = {
  ok: true,
  host: "github.com",
  requests: [
    { number: 7, title: "feat: dark theme", url: "https://github.com/my-org/my-app/pull/7", author: "dev-two", draft: false },
    { number: 8, title: "<b>fix</b>: login", url: "https://github.com/my-org/my-app/pull/8", author: "dev-three", draft: true },
  ],
};

const REVIEWING = agent("review-7-1a2b", { name: "review-7", role: "lead", branch: "orch/review-7-1a2b" });

let readRequests: ReturnType<typeof vi.fn<(project: string) => Promise<ReviewRequestsResult>>>;
let start: ReturnType<typeof vi.fn<(project: string, number: number) => Promise<StartReviewResult>>>;
let selected: string[];
let stopListening: () => void;

beforeEach(() => {
  readRequests = vi.fn(async () => REQUESTS);
  start = vi.fn(async (): Promise<StartReviewResult> => ({ ok: true, agentId: "review-8-9f3c" }));
  const state: LiveState = live([REVIEWING]);
  window.openfleet = {
    folder: fakeFolder(),
    release: noRelease(),
    forge: noForge(),
    dictation: fakeDictation().api,
    diagram: fakeDiagram(),
    issues: noIssues(),
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    appearance: { load: async () => null, save: async () => {}, onChanged: () => () => {} },
    layout: { load: async () => null, save: async () => {} },
    agentd: {
      call: vi.fn(async () => ({})),
      current: async () => state,
      watchEvents: () => () => {},
      watchChat: () => () => {},
      onState: () => () => {},
    },
    terminal: fakeTerminal().api,
    git: { ...noGit(), reviewRequests: readRequests, startReview: start },
    preview: fakePreview().api,
  };
  selected = [];
  stopListening = onSelectAgent((id) => selected.push(id));
});

afterEach(() => {
  stopListening();
  cleanup();
});

describe("Review requests", () => {
  it("lists the pull requests waiting for the user's review, host text as text", async () => {
    render(<PullPanel />);
    const list = await screen.findByRole("list");
    expect(readRequests).toHaveBeenCalledWith("my-app");
    expect(screen.getByText("Review requests (2)")).toBeTruthy();
    const [seven, eight] = within(list).getAllByRole("listitem");
    expect(seven.textContent).toContain("#7 feat: dark theme");
    expect(eight.textContent).toContain("<b>fix</b>: login");
    expect(eight.textContent).toContain("by dev-three · draft");
  });

  it("opens the review a request already has", async () => {
    render(<PullPanel />);
    const list = await screen.findByRole("list");
    const [seven] = within(list).getAllByRole("listitem");
    await userEvent.click(within(seven).getByRole("button", { name: "Open review" }));
    expect(selected).toEqual(["review-7-1a2b"]);
    expect(start).not.toHaveBeenCalled();
  });

  it("starts the review team on a request and opens its session", async () => {
    render(<PullPanel />);
    const list = await screen.findByRole("list");
    const [, eight] = within(list).getAllByRole("listitem");
    await userEvent.click(within(eight).getByRole("button", { name: "Review with agents" }));
    expect(start).toHaveBeenCalledWith("my-app", 8, undefined);
    await waitFor(() => expect(selected).toEqual(["review-8-9f3c"]));
    expect(screen.queryByText(/^Started/)).toBeNull();
  });

  it("says why a review couldn't start", async () => {
    start.mockResolvedValue({ ok: false, error: "#8 changed while it was fetched: try again." });
    render(<PullPanel />);
    const list = await screen.findByRole("list");
    const [, eight] = within(list).getAllByRole("listitem");
    await userEvent.click(within(eight).getByRole("button", { name: "Review with agents" }));
    expect(await screen.findByText("#8 changed while it was fetched: try again.")).toBeTruthy();
    expect(selected).toEqual([]);
  });

  it("says why the requests can't be read, and reads them again on Refresh", async () => {
    readRequests.mockResolvedValueOnce({ ok: false, error: "Not signed in to github.com." });
    render(<PullPanel />);
    expect(await screen.findByText("Not signed in to github.com.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Refresh review requests" }));
    expect(await screen.findByRole("list")).toBeTruthy();
    expect(readRequests).toHaveBeenCalledTimes(2);
  });

  it("lists those of every repository a folder holds, and names one that fails", async () => {
    const state = live([]);
    const repo = (name: string) => ({ name, path: `~/src/my-app/${name}`, branch: "main" });
    Object.assign(state.projects[0], {
      base_branch: "",
      git: false,
      repos: ["backend", "docs", "frontend"].map(repo),
    });
    window.openfleet.agentd.current = async () => state;
    window.openfleet.git.reviewRequests = async (_project, name) =>
      name === "docs"
        ? Promise.reject(new Error("no remote"))
        : { ...REQUESTS, requests: [{ ...REQUESTS.requests[0], title: `Of ${name}` }] };
    render(<PullPanel />);
    const rows = within(await screen.findByRole("list")).getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector(".number")?.textContent)).toEqual([
      "backend #7",
      "frontend #7",
    ]);
    expect(screen.getByText("docs: no remote")).toBeTruthy();
    // The same number in another repository is another review.
    await userEvent.click(within(rows[1]).getByRole("button", { name: "Review with agents" }));
    expect(start).toHaveBeenCalledWith("my-app", 7, "frontend");
  });
});
