// A stand-in for the preload's `terminal` group: records what the UI asks, and lets a test push
// the main process's terminal list and output.

import { vi } from "vitest";

import type { TerminalInfo } from "../../src/main/terminals";

export function terminalInfo(id: string, fields: Partial<TerminalInfo> = {}): TerminalInfo {
  return {
    id,
    agentId: "fix-login-3f2a",
    kind: "shell",
    title: "zsh",
    agentName: "fix login",
    repo: null,
    command: null,
    where: "~/src/my-app/.orch/worktrees/fix-login-3f2a",
    busy: false,
    exited: false,
    exitCode: null,
    attention: null,
    problem: null,
    ...fields,
  };
}

export function fakeTerminal(list: TerminalInfo[] = [], scrollback: Record<string, string> = {}) {
  const changed = new Set<(list: TerminalInfo[]) => void>();
  const data = new Set<(id: string, chunk: string) => void>();
  const api = {
    open: vi.fn(async (agentId: string, another = false, _repo: string | null = null) =>
      terminalInfo(another ? "t-new" : "t-1", { agentId }),
    ),
    run: vi.fn(async (_agentId: string) => {}),
    restart: vi.fn(async (_id: string) => {}),
    takeOver: vi.fn(async (agentId: string) =>
      terminalInfo("t-9", { agentId, kind: "takeover", title: "fix login (take-over)" }),
    ),
    handBack: vi.fn(async () => {}),
    list: vi.fn(async () => list),
    attach: vi.fn(async (id: string) => scrollback[id] ?? ""),
    write: vi.fn(),
    resize: vi.fn(),
    seen: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    onData(callback: (id: string, chunk: string) => void) {
      data.add(callback);
      return () => void data.delete(callback);
    },
    onChanged(callback: (list: TerminalInfo[]) => void) {
      changed.add(callback);
      return () => void changed.delete(callback);
    },
  };
  return {
    api,
    pushList: (next: TerminalInfo[]) => changed.forEach((callback) => callback(next)),
    pushData: (id: string, chunk: string) => data.forEach((callback) => callback(id, chunk)),
  };
}
