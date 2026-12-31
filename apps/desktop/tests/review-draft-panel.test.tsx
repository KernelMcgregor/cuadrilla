// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ReviewDraft,
  ReviewDraftResult,
  ReviewSubmission,
  SubmitReviewResult,
} from "../src/main/reviewDraft";
import type { ServiceStatus } from "../src/main/service";
import { PullPanel } from "../src/renderer/pr/PullPanel";
import { selectAgent } from "../src/renderer/session/selection";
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

const LEAD = agent("review-8-1a2b", { name: "review-8", role: "lead", status: "done", branch: "orch/review-8-1a2b" });
const REVIEWER = agent("reviewer-3f2a", { name: "reviewer", parent_id: LEAD.id, branch: null });
const HEAD = "4".repeat(40);

const DRAFT: ReviewDraft = {
  kind: "github",
  host: "github.com",
  number: 8,
  title: "fix: login after reset",
  url: "https://github.com/my-org/my-app/pull/8",
  headSha: HEAD,
  moved: null,
  event: "REQUEST_CHANGES",
  body: "Resets the session, but not on a failed sign-in.",
  comments: [
    { path: "src/login.ts", line: 11, body: "Reset after a failed sign-in too." },
    { path: "src/login.ts", line: 12, body: "<b>Not</b> markup." },
  ],
  posted: null,
};

let readDraft: ReturnType<typeof vi.fn<(agentId: string) => Promise<ReviewDraftResult>>>;
let submit: ReturnType<
  typeof vi.fn<(agentId: string, review: ReviewSubmission) => Promise<SubmitReviewResult>>
>;
let pushState: (state: unknown) => void;

beforeEach(() => {
  readDraft = vi.fn(async (): Promise<ReviewDraftResult> => ({ ok: true, draft: structuredClone(DRAFT) }));
  submit = vi.fn(async (): Promise<SubmitReviewResult> => ({
    ok: true,
    url: "https://github.com/my-org/my-app/pull/8#pullrequestreview-4002",
  }));
  const state: LiveState = live([LEAD, REVIEWER]);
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
      onState: (callback) => {
        pushState = callback;
        return () => {};
      },
    },
    terminal: fakeTerminal().api,
    git: { ...noGit(), reviewDraft: readDraft, submitReview: submit },
    preview: fakePreview().api,
  };
  selectAgent(REVIEWER.id);
});

afterEach(cleanup);

describe("The draft review", () => {
  it("shows the review team's draft for any agent of the review task, host text as text", async () => {
    render(<PullPanel />);
    const heading = await screen.findByRole("heading", { level: 3 });
    expect(heading.textContent).toBe("Draft review of #8 fix: login after reset");
    expect(readDraft).toHaveBeenCalledWith(LEAD.id);
    expect((screen.getByLabelText("Review") as HTMLTextAreaElement).value).toBe(DRAFT.body);
    expect((screen.getByRole("combobox", { name: /Verdict/ }) as HTMLSelectElement).value).toBe(
      "REQUEST_CHANGES",
    );
    const comment = screen.getByLabelText("Comment on src/login.ts:12") as HTMLTextAreaElement;
    expect(comment.value).toBe("<b>Not</b> markup.");
  });

  it("posts nothing on Submit or Cancel, and the edited review only on Post review", async () => {
    render(<PullPanel />);
    const review = (await screen.findByLabelText("Review")) as HTMLTextAreaElement;
    await userEvent.clear(review);
    await userEvent.type(review, "Needs one more reset.");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: /Verdict/ }), "COMMENT");
    const lines = screen.getByRole("region", { name: "Line comments" });
    await userEvent.click(within(lines).getAllByRole("button", { name: "Remove" })[1]);

    await userEvent.click(screen.getByRole("button", { name: "Submit review" }));
    const confirm = screen.getByRole("region", { name: "Confirm" });
    expect(confirm.textContent).toContain("Post this review to #8 on github.com as Comment, with 1 line comment?");
    await userEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(submit).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Submit review" }));
    expect(submit).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Post review" }));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(LEAD.id, {
      event: "COMMENT",
      body: "Needs one more reset.",
      comments: [DRAFT.comments[0]],
      commitSha: HEAD,
    });
    expect(await screen.findByText("Posted")).toBeTruthy();
    expect(
      screen.getByText("https://github.com/my-org/my-app/pull/8#pullrequestreview-4002"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Submit review" })).toBeNull();
  });

  it("shows a posted review as posted after the panel remounts, and offers no Submit", async () => {
    const url = "https://github.com/my-org/my-app/pull/8#pullrequestreview-4002";
    // The main process remembers the post, as src/main/reviewDraft.ts does.
    let posted: ReviewSubmission | null = null;
    submit.mockImplementation(async (_agentId, review) => {
      posted = review;
      return { ok: true, url };
    });
    readDraft.mockImplementation(async () => {
      const draft = structuredClone(DRAFT);
      return { ok: true, draft: posted === null ? draft : { ...draft, ...posted, posted: url } };
    });
    const first = render(<PullPanel />);
    const review = (await screen.findByLabelText("Review")) as HTMLTextAreaElement;
    await userEvent.type(review, " Edited.");
    await userEvent.click(screen.getByRole("button", { name: "Submit review" }));
    await userEvent.click(screen.getByRole("button", { name: "Post review" }));
    await screen.findByText("Posted");
    first.unmount();

    render(<PullPanel />);
    expect(await screen.findByText("Posted")).toBeTruthy();
    expect(screen.getByText(url)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Submit review" })).toBeNull();
    const shown = screen.getByLabelText("Review") as HTMLTextAreaElement;
    expect(shown.value).toBe(`${DRAFT.body} Edited.`);
    expect(shown.readOnly).toBe(true);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("keeps the edits when the draft is read again", async () => {
    render(<PullPanel />);
    const review = (await screen.findByLabelText("Review")) as HTMLTextAreaElement;
    await userEvent.type(review, " Edited.");
    act(() => pushState(live([{ ...LEAD, status: "waiting" }, REVIEWER])));
    await vi.waitFor(() => expect(readDraft).toHaveBeenCalledTimes(2));
    expect((screen.getByLabelText("Review") as HTMLTextAreaElement).value).toBe(`${DRAFT.body} Edited.`);
  });

  it("says why it was not posted, and lets the user try again", async () => {
    submit.mockResolvedValueOnce({ ok: false, error: "Couldn't post the review of #8 to github.com." });
    render(<PullPanel />);
    await userEvent.click(await screen.findByRole("button", { name: "Submit review" }));
    await userEvent.click(screen.getByRole("button", { name: "Post review" }));
    expect(await screen.findByText("Couldn't post the review of #8 to github.com.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Submit review" })).toBeTruthy();
  });

  it("says when there is no draft yet", async () => {
    readDraft.mockResolvedValue({ ok: true, draft: null, reason: "The review team is still working." });
    render(<PullPanel />);
    expect(await screen.findByText("The review team is still working.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Submit review" })).toBeNull();
  });

  it("offers no Submit once the pull request has moved on since the review", async () => {
    const why = "#8 has new commits since the team reviewed it.";
    readDraft.mockResolvedValue({ ok: true, draft: { ...structuredClone(DRAFT), moved: why } });
    render(<PullPanel />);
    expect(await screen.findByText(why)).toBeTruthy();
    const submitButton = screen.getByRole("button", { name: "Submit review" }) as HTMLButtonElement;
    expect(submitButton.disabled).toBe(true);
  });

  it("tells of a newer answer, and loads it only when asked", async () => {
    render(<PullPanel />);
    const review = (await screen.findByLabelText("Review")) as HTMLTextAreaElement;
    await userEvent.type(review, " Edited.");
    readDraft.mockResolvedValue({ ok: true, draft: { ...structuredClone(DRAFT), body: "A second answer." } });
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    const newer = await screen.findByRole("region", { name: "Newer draft" });
    expect(newer.textContent).toContain("The review lead has answered again");
    expect(review.value).toBe(`${DRAFT.body} Edited.`);
    await userEvent.click(within(newer).getByRole("button", { name: "Discard edits and load it" }));
    expect((screen.getByLabelText("Review") as HTMLTextAreaElement).value).toBe("A second answer.");
    expect(screen.queryByRole("region", { name: "Newer draft" })).toBeNull();
  });

  it("keeps the edits when another agent of the same review is selected", async () => {
    render(<PullPanel />);
    const review = (await screen.findByLabelText("Review")) as HTMLTextAreaElement;
    await userEvent.type(review, " Edited.");
    act(() => selectAgent(LEAD.id));
    expect((screen.getByLabelText("Review") as HTMLTextAreaElement).value).toBe(`${DRAFT.body} Edited.`);
  });

  it("offers no request for changes on GitLab", async () => {
    readDraft.mockResolvedValue({ ok: true, draft: { ...structuredClone(DRAFT), kind: "gitlab", event: "COMMENT" } });
    render(<PullPanel />);
    const verdict = (await screen.findByRole("combobox", { name: /Verdict/ })) as HTMLSelectElement;
    const option = within(verdict).getByRole("option", { name: "Request changes" }) as HTMLOptionElement;
    expect(option.disabled).toBe(true);
  });
});
