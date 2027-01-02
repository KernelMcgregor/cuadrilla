// @vitest-environment jsdom
// Which env files a chat's copies get: chosen in Settings > Worktrees (docs/design/68), and picked or
// switched for one chat (docs/design/69).

import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EnvNews, hasNews, isPicked, PickedEnv } from "../src/renderer/setup/EnvBar";
import { envItems, useChatEnv, type ChatEnv, type RepoEnv } from "../src/renderer/setup/envFiles";
import { SetupCard } from "../src/renderer/setup/SetupCard";
import { WorktreeSettings } from "../src/renderer/setup/WorktreeSettings";
import { agent, live } from "./fixtures/live";

const PATH = "/api/projects/my-app/env-files";
const CHAT = "/api/projects/my-app/chats/lead-1a2b/env-files";

let envs: RepoEnv[];
let setups: unknown[];
const answer = async (method: string, path: string, body?: unknown): Promise<unknown> => {
  if (path !== PATH) return { repos: path.endsWith("/setup") ? setups : [] };
  if (method === "POST") {
    const { repo, files, ...rest } = body as { repo: string; files?: string[] } & Partial<RepoEnv>;
    envs = envs.map((each) =>
      each.repo === repo
        ? {
            ...each,
            ...rest,
            files: files ? each.files.map((file) => ({ ...file, chosen: files.includes(file.path) })) : each.files,
          }
        : each,
    );
  }
  return { repos: envs };
};
const call = vi.fn(answer);
const posted = () =>
  call.mock.calls.filter(([method]) => method === "POST").map(([, path, body]) => [path, body]);

beforeEach(() => {
  const file = (path: string, values: number, chosen = true) => ({ path, values, chosen });
  envs = [
    { repo: "backend", name: "backend", mode: "lead", files: [file(".env", 9)], start: ".env.worktree", starts: [".env.worktree", ".env.example"] },
    { repo: "frontend", name: "frontend", mode: "mine", files: [file(".env.local", 12), file("packages/mail/.env", 1)], start: "", starts: [] },
  ];
  const command = { command: "npm ci", confirmed: true, found: "npm ci", found_in: ["package-lock.json"] };
  setups = ["backend", "frontend"].map((name) => ({ repo: name, name, ...command }));
  call.mockReset().mockImplementation(answer);
  window.openfleet = {
    service: { status: async () => ({ state: "running" }), onStatus: () => () => {} },
    agentd: { call, current: async () => live([agent("lead-1a2b")]), onState: () => () => {} },
  } as unknown as typeof window.openfleet;
});
afterEach(cleanup);
afterEach(() => void vi.useRealTimers());

const chatEnv = (fields: Partial<ChatEnv> = {}): ChatEnv => ({
  ...{ repo: "backend", name: "backend", mode: "mine", by: null, why: "", own: true },
  ...{ files: [".env"], left: {}, outdated: [], edited: [] },
  ...fields,
});

describe("the env file in Settings > Worktrees", () => {
  const show = async () => {
    render(<WorktreeSettings project="my-app" />);
    const choice = await screen.findByRole("group", { name: "Env file of frontend" });
    await waitFor(() =>
      expect(within(choice).getByRole<HTMLButtonElement>("button", { name: "Its own" }).disabled).toBe(false),
    );
    return { frontend: screen.getByRole("form", { name: "frontend" }), backend: screen.getByRole("form", { name: "backend" }) };
  };

  it("shows your files with how many values each has, and leaves one out", async () => {
    const { frontend } = await show();
    expect(frontend.textContent).toContain(".env.local12 values");
    expect(frontend.textContent).toContain("packages/mail/.env1 value");
    await userEvent.click(within(frontend).getByRole("checkbox", { name: /packages/ }));
    expect(posted()).toEqual([[PATH, { repo: "frontend", files: [".env.local"] }]]);
    await waitFor(() =>
      expect(within(frontend).getByRole<HTMLInputElement>("checkbox", { name: /packages/ }).checked).toBe(false),
    );
  });

  it("takes another choice at once, and says what its own lacks", async () => {
    const { frontend } = await show();
    await userEvent.click(within(frontend).getByRole("button", { name: "Its own" }));
    expect(posted()).toEqual([[PATH, { repo: "frontend", mode: "own" }]]);
    expect(await within(frontend).findByText(/There is no file for its own to start from/)).toBeTruthy();
  });

  it("names the file its own start from", async () => {
    const { backend } = await show();
    expect(backend.textContent).toContain("The lead copies yours, unless the task changes the database");
    await userEvent.selectOptions(within(backend).getByRole("combobox"), ".env.example");
    expect(posted()).toEqual([[PATH, { repo: "backend", start: ".env.example" }]]);
  });

  it("says what was refused", async () => {
    const { frontend } = await show();
    call.mockRejectedValueOnce(new Error("only the owner chooses env files"));
    await userEvent.click(within(frontend).getByRole("button", { name: "Its own" }));
    expect((await screen.findByRole("alert")).textContent).toBe("only the owner chooses env files");
    expect(within(frontend).getAllByRole("checkbox")).toHaveLength(2); // as it was
  });

  it("builds a second click on the first, before that one is kept", async () => {
    const { frontend } = await show();
    let keep = (_: unknown) => {};
    call.mockImplementationOnce(() => new Promise((resolve) => (keep = resolve)));
    await userEvent.click(within(frontend).getByRole("checkbox", { name: /local/ }));
    await userEvent.click(within(frontend).getByRole("checkbox", { name: /packages/ }));
    expect(posted()).toHaveLength(1); // one after the other
    window.dispatchEvent(new Event("focus")); // no read in between
    await act(async () => keep({ repos: envs }));
    await waitFor(() => expect(posted()).toHaveLength(2));
    expect(posted()[1]).toEqual([PATH, { repo: "frontend", files: [] }]);
    const boxes = within(frontend).getAllByRole<HTMLInputElement>("checkbox");
    await waitFor(() => expect(boxes.map((each) => each.checked)).toEqual([false, false]));
  });

  it("has a place for the folder's own, which has nothing to set up", async () => {
    setups = [];
    envs = [{ ...envs[1], repo: "", name: "notes" }];
    render(<WorktreeSettings project="my-app" />);
    expect(await screen.findByRole("region", { name: "notes" })).toBeTruthy();
  });

  it("shows none of it with a service that has none", async () => {
    call.mockImplementation(async (_, path) => {
      if (path === PATH) throw new Error("Not Found");
      return { repos: setups };
    });
    render(<WorktreeSettings project="my-app" />);
    await screen.findByRole("form", { name: "backend" });
    expect(screen.queryByText("Env file")).toBeNull();
    expect(screen.queryByText(/Agents see the names/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the env file of a chat", () => {
  it("says what the lead picked and why, and switches it", async () => {
    const onUse = vi.fn(async () => {});
    const env = chatEnv({ mode: "own", by: "lead", why: "This task changes the database." });
    const { rerender } = render(<PickedEnv env={env} onUse={onUse} />);
    const bar = screen.getByRole("region", { name: "Env file of backend" });
    expect(bar.textContent).toContain("backend has its own env file. This task changes the database.");
    await userEvent.click(screen.getByRole("button", { name: "Use mine instead" }));
    expect(onUse).toHaveBeenCalledWith("backend", "mine");

    expect([isPicked(env), isPicked({ ...env, by: "owner" }), isPicked(chatEnv({ by: "owner" }))]).toEqual([true, true, false]);
    rerender(<PickedEnv env={{ ...env, files: [], left: { ".env": ".env.example isn't there" } }} onUse={onUse} />);
    expect(bar.textContent).toContain("backend has no env file.");
    rerender(<PickedEnv env={chatEnv({ by: "lead", why: "It reads only." })} onUse={onUse} />);
    expect(bar.textContent).toContain("backend has your env file. It reads only.");
    onUse.mockRejectedValueOnce(new Error("not now"));
    await userEvent.click(screen.getByRole("button", { name: "Give it its own" }));
    expect((await screen.findByRole("alert")).textContent).toBe("not now");
  });

  it("offers yours that changed, and says what an agent's change comes to", async () => {
    const onUse = vi.fn(async () => {});
    const env = chatEnv({ files: [".env", "a/.env"], outdated: [".env"], edited: ["a/.env"] });
    const { rerender } = render(<EnvNews env={env} onUse={onUse} />);
    expect(screen.getByRole("region").textContent).toContain(
      "Your .env in backend changed. This chat still has the old one. An agent changed a/.env here, and yours replaces that.",
    );
    rerender(<EnvNews env={chatEnv({ outdated: [".env.local"] })} onUse={onUse} />);
    expect(screen.getByRole("region").textContent).toContain(
      "Your .env.local in backend is new. This chat doesn’t have it.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Use the new one" }));
    expect(onUse).toHaveBeenCalledWith("backend", "mine");
  });

  it("says when a file is left out because Git would commit it", () => {
    const env = chatEnv({ left: { ".env": "Git doesn't ignore it there", "a/.env": "there was one already" } });
    expect([hasNews(env), hasNews(chatEnv()), isPicked(env)]).toEqual([true, false, false]);
    render(<EnvNews env={env} onUse={async () => {}} />);
    expect(screen.getByRole("region").textContent).toContain(".env isn’t in this chat’s copy of backend.");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is in the chat's menu, for each repository that has another to give", () => {
    const use = vi.fn();
    const items = envItems(
      [chatEnv(), chatEnv({ repo: "web", name: "web", mode: "own" }), chatEnv({ repo: "docs", name: "docs", own: false })],
      use,
    );
    expect(items.map(([label]) => label)).toEqual(["Give it its own env file in backend", "Use my env file in web"]);
    items.forEach(([, action]) => action());
    expect(use.mock.calls).toEqual([["backend", "own"], ["web", "mine"]]);
    expect(envItems([chatEnv()], use)[0][0]).toBe("Give it its own env file");
  });

  it("is named in the card of its setup", () => {
    const ready = { repo: "backend", name: "backend", command: "uv sync", state: "ready", seconds: 11, why: null, tail: "" };
    render(<SetupCard setups={[ready]} ownEnv={new Set(["backend"])} path="" started onAnswer={() => {}} />);
    expect(screen.getByRole("listitem").textContent).toContain("uv sync · its own env file");
  });

  it("is read again while the chat works, and everywhere once it is switched", async () => {
    vi.useFakeTimers();
    const reads = () => call.mock.calls.filter(([method, path]) => method === "GET" && path === CHAT).length;
    const working = renderHook(() => useChatEnv("my-app", "lead-1a2b", "working", true));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(reads()).toBe(2);
    working.unmount();
    renderHook(() => useChatEnv("my-app", "lead-1a2b", "waiting"));
    const { result } = renderHook(() => useChatEnv("my-app", "lead-1a2b", "waiting"));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(reads()).toBe(4);
    await act(() => result.current.give("backend", "mine"));
    expect(posted()).toEqual([[CHAT, { repo: "backend", mode: "mine" }]]);
    expect(reads()).toBe(6);
  });
});
