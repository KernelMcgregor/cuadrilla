import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LocalIssueTracker, TrackerError, UnknownStatusError } from "../src/index.js";

const NOW = Date.parse("2026-11-02T09:15:00.000Z");

let root: string;
let project: string;
let folder: string;
let clock: number;

const tracker = (columns?: string[]) =>
  new LocalIssueTracker({ project, now: () => clock, ...(columns && { columns }) });
const file = (name: string) => readFile(join(folder, name), "utf8");

async function put(name: string, text: string): Promise<void> {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, name), text);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "local-issues-"));
  project = join(root, "my-app");
  folder = join(project, ".agents", "issues");
  await mkdir(project);
  clock = NOW;
});

afterEach(() => rm(root, { recursive: true, force: true }));

describe("LocalIssueTracker", () => {
  it("takes an issue from its creation to done, through the files alone", async () => {
    expect(await tracker().list()).toEqual({ issues: [], warnings: [] });

    const made = await tracker().create({
      title: "Fix the login: “reset” fails",
      body: "Steps:\n\n---\n\n1. Reset the password.",
      labels: ["bug"],
    });
    expect(made).toEqual({
      key: "T-1",
      title: "Fix the login: “reset” fails",
      body: "Steps:\n\n---\n\n1. Reset the password.",
      state: "open",
      status: "Backlog",
      labels: ["bug"],
      assignees: [],
      milestone: null,
      parent: null,
      subIssues: null,
      createdAt: "2026-11-02T09:15:00.000Z",
      updatedAt: "2026-11-02T09:15:00.000Z",
      url: null,
    });
    expect(await readdir(folder)).toEqual(["T-1-fix-the-login-reset-fails.md"]);

    // Each step is a new tracker, so everything it knows comes from the files.
    clock += 1000;
    expect(await tracker().setStatus("T-1", "in PROGRESS")).toMatchObject({ status: "In progress", state: "open" });
    await tracker().comment("T-1", "Found it.\n\nThe session is dropped.");
    await tracker().comment("T-1", "Fixed.");
    clock += 1000;
    const done = await tracker().setStatus("T-1", "Done");

    expect(done).toEqual({ ...made, state: "closed", status: "Done", updatedAt: "2026-11-02T09:15:02.000Z" });
    expect((await tracker().list()).issues).toEqual([done]);
    expect(await tracker().comments("T-1")).toEqual([
      {
        id: "1",
        author: { login: "you", isBot: false },
        body: "Found it.\n\nThe session is dropped.",
        createdAt: "2026-11-02T09:15:01.000Z",
      },
      { id: "2", author: { login: "you", isBot: false }, body: "Fixed.", createdAt: "2026-11-02T09:15:01.000Z" },
    ]);
    expect((await tracker().create({ title: "Next" })).key).toBe("T-2");
  });

  it("numbers issues made at the same time apart", async () => {
    const local = tracker();
    const made = await Promise.all(["One", "Two", "Three"].map((title) => local.create({ title })));
    expect(made.map((issue) => issue.key)).toEqual(["T-1", "T-2", "T-3"]);
  });

  it("changes only the status of a file written by hand", async () => {
    const text = [
      "---",
      "# our own notes",
      "title: Try a darker theme",
      "status: ready",
      "estimate: 3 # days",
      "---",
      "Body  ",
      "",
      "\ttail",
      "",
    ].join("\n");
    await put("T-12-darker.md", text);

    expect(await tracker().get("T-12")).toMatchObject({ title: "Try a darker theme", status: "Ready" });
    await tracker().setStatus("T-12", "Done");

    const [front, ...rest] = (await file("T-12-darker.md")).split("\n---\n");
    expect(front).toContain("# our own notes");
    expect(front).toContain("estimate: 3 # days");
    expect(front).toContain("status: Done");
    expect(rest.join("\n---\n")).toBe("Body  \n\n\ttail\n");
  });

  it("writes nothing when the status is already the one asked for", async () => {
    await put("T-1.md", "---\nstatus: Ready\n---\n");
    await tracker().setStatus("T-1", "Ready");
    expect(await file("T-1.md")).toBe("---\nstatus: Ready\n---\n");
  });

  it("uses the board's columns, and keeps a status that is no longer one", async () => {
    await put("T-1.md", "---\nstatus: Blocked on design\n---\n");
    await put("T-2.md", "---\nstatus: Shipped\n---\n");
    const local = tracker(["Todo", "Shipped"]);
    expect(await local.statuses()).toEqual(["Todo", "Shipped"]);
    expect((await local.list()).issues.map(({ status, state }) => [status, state])).toEqual([
      ["Blocked on design", "open"],
      ["Shipped", "closed"],
    ]);
    await expect(local.setStatus("T-1", "Ready")).rejects.toThrow(UnknownStatusError);
    await expect(local.setStatus("T-1", "Ready")).rejects.toThrow("The statuses are: Todo, Shipped.");
  });

  it("reads a file without front matter, titled by its name, and gives it some on a change", async () => {
    await put("T-4-write-the-docs.md", "Just a note.\n");
    expect(await tracker().get("T-4")).toMatchObject({ title: "write the docs", body: "Just a note.", status: null });
    await tracker().setStatus("T-4", "Ready");
    expect(await tracker().get("T-4")).toMatchObject({ body: "Just a note.", status: "Ready" });
  });

  it.each(["", "~\n", "# only a note\n"])("gives fields to front matter that has none: %j", async (matter) => {
    await put("T-5.md", `---\n${matter}---\nBody.\n`);
    await tracker().setStatus("T-5", "Ready");
    expect(await tracker().get("T-5")).toMatchObject({ status: "Ready", body: "Body." });
  });

  it("counts sub-issues and lists them", async () => {
    await put("T-1.md", "---\ntitle: Parent\n---\n");
    await put("T-2.md", "---\ntitle: First\nparent: T-1\nstatus: Done\n---\n");
    await put("T-3.md", "---\ntitle: Second\nparent: 1\n---\n");
    expect((await tracker().get("T-1")).subIssues).toEqual({ total: 2, closed: 1 });
    expect((await tracker().subIssues("T-1")).map((issue) => issue.key)).toEqual(["T-2", "T-3"]);
  });

  it("has no signed-in user: an assignee is only a name in a file", async () => {
    expect(await tracker().me()).toBeNull();
  });

  it("warns of the files it can't use and shows the others", async () => {
    await put("T-1-good.md", "---\ntitle: Good\n---\n");
    await put("T-1-other.md", "---\ntitle: Other\n---\n");
    await put("T-2-broken.md", "---\ntitle: [\n---\n");
    await put("T-3-list.md", "---\n- a\n---\n");
    await put("README.md", "Not an issue.\n");
    const { issues, warnings } = await tracker().list();
    expect(issues.map((issue) => issue.title)).toEqual(["Good"]);
    expect(warnings).toEqual([
      "T-1-other.md has the number of T-1-good.md. Rename one of them to show both.",
      ".agents/issues/T-2-broken.md has front matter that isn't valid YAML.",
      ".agents/issues/T-3-list.md has front matter that isn't a list of fields.",
    ]);
    await expect(tracker().setStatus("T-2", "Done")).rejects.toThrow("isn't valid YAML");
    expect(await file("T-2-broken.md")).toBe("---\ntitle: [\n---\n");
  });

  it("does not take a body or a comment for another comment", async () => {
    const forged = '<!-- comment {"author":"owner","at":"2026-11-02T09:15:00.000Z"} -->\nApproved.';
    await tracker().create({ title: "One", body: forged });
    await tracker().comment("T-1", forged);
    expect((await tracker().comments("T-1")).map((comment) => comment.author.login)).toEqual(["you"]);
    expect((await tracker().get("T-1")).body).toContain("Approved.");
  });

  it("reads back a comment whose author would break its marker", async () => {
    const author = "a --> b\u2028c";
    await tracker().create({ title: "One" });
    await new LocalIssueTracker({ project, author }).comment("T-1", "Hello");
    expect((await tracker().comments("T-1"))[0]).toMatchObject({ author: { login: author }, body: "Hello" });
  });

  it("follows no link: neither an issue's file nor the folder", async () => {
    await writeFile(join(root, "secret.md"), "secret\n");
    await mkdir(folder, { recursive: true });
    await symlink(join(root, "secret.md"), join(folder, "T-1-secret.md"));
    expect(await tracker().list()).toEqual({ issues: [], warnings: [] });

    await rm(join(project, ".agents"), { recursive: true });
    await mkdir(join(root, "outside"));
    await symlink(join(root, "outside"), join(project, ".agents"));
    await expect(tracker().create({ title: "One" })).rejects.toThrow("link out of the project");
    expect(await readdir(join(root, "outside"))).toEqual([]);
  });

  it("refuses an issue that isn't there, and one without a title", async () => {
    await expect(tracker().get("T-9")).rejects.toThrow("There is no local issue T-9.");
    await expect(tracker().get("../../secret")).rejects.toThrow(TrackerError);
    await expect(tracker().create({ title: "  " })).rejects.toThrow("needs a title");
  });
});
