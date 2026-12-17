// What the UI may ask of the main process: the service's status and its changes, the layout
// saved for a repo, agentd's routes, live state and an agent's new events, the agents'
// terminals, and a project's graph and pull requests.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

import type { Method } from "../main/agentd";
import type { PullsResult } from "../main/forge";
import type { GitGraph } from "../main/git";
import type { ServiceStatus } from "../main/service";
import type { TerminalInfo } from "../main/terminals";

type CallResult = { ok: true; data: unknown } | { ok: false; error: string };

const api = {
  service: {
    status: (): Promise<ServiceStatus> => ipcRenderer.invoke("service:status"),
    onStatus(callback: (status: ServiceStatus) => void): () => void {
      const listener = (_event: IpcRendererEvent, status: ServiceStatus) => callback(status);
      ipcRenderer.on("service:status", listener);
      return () => ipcRenderer.removeListener("service:status", listener);
    },
  },
  layout: {
    /** The repo's saved layout as stored, unchecked (see `parseLayout`), or null. */
    load: (repo: string): Promise<unknown> => ipcRenderer.invoke("layout:load", repo),
    save: (repo: string, layout: unknown): Promise<void> =>
      ipcRenderer.invoke("layout:save", repo, layout),
  },
  agentd: {
    /** One of the IDE's agentd routes (see `allowed`): its JSON reply, or a thrown error
     *  with agentd's message. */
    async call(method: Method, path: string, body?: unknown): Promise<unknown> {
      const result: CallResult = await ipcRenderer.invoke("agentd:call", method, path, body);
      if (!result.ok) throw new Error(result.error);
      return result.data;
    },
    /** The last live state (the body of `/api/state`), or null before the first. */
    current: (): Promise<unknown> => ipcRenderer.invoke("agentd:current"),
    onState(callback: (state: unknown) => void): () => void {
      const listener = (_event: IpcRendererEvent, state: unknown) => callback(state);
      ipcRenderer.on("agentd:state", listener);
      return () => ipcRenderer.removeListener("agentd:state", listener);
    },
    /** The agent's new events (rows of `/api/agents/<id>/events`) after event `after`, until
     *  the returned stop. A window watches one agent at a time: a new watch ends the last. */
    watchEvents(agentId: string, after: number, callback: (rows: unknown[]) => void): () => void {
      const listener = (_event: IpcRendererEvent, id: unknown, rows: unknown) => {
        if (id === agentId && Array.isArray(rows)) callback(rows);
      };
      ipcRenderer.on("agentd:events", listener);
      ipcRenderer.send("agentd:watch", agentId, after);
      return () => {
        ipcRenderer.removeListener("agentd:events", listener);
        ipcRenderer.send("agentd:unwatch", agentId);
      };
    },
  },
  git: {
    /** The commits, branches and worktrees of the live state's project, by name; a thrown error
     *  says why not. */
    async graph(project: string): Promise<GitGraph> {
      const result: CallResult = await ipcRenderer.invoke("git:graph", project);
      if (!result.ok) throw new Error(result.error);
      return result.data as GitGraph;
    },
    /** The project's open pull requests, or why they can't be read (no remote, no sign-in). */
    pulls: (project: string): Promise<PullsResult> => ipcRenderer.invoke("git:pulls", project),
  },
  terminal: {
    /** The agent's live terminal, or a new shell in its worktree; a thrown error says why not. */
    async open(agentId: string): Promise<TerminalInfo> {
      const result: CallResult = await ipcRenderer.invoke("terminal:open", agentId);
      if (!result.ok) throw new Error(result.error);
      return result.data as TerminalInfo;
    },
    /** Take the agent's conversation over in a terminal (agentd holds its turns meanwhile);
     *  a thrown error says why not, such as a turn that is running. */
    async takeOver(agentId: string): Promise<TerminalInfo> {
      const result: CallResult = await ipcRenderer.invoke("terminal:takeover", agentId);
      if (!result.ok) throw new Error(result.error);
      return result.data as TerminalInfo;
    },
    /** End a take-over: its CLI ends, and the agent is handed back. */
    handBack: (id: string): Promise<void> => ipcRenderer.invoke("terminal:handback", id),
    list: (): Promise<TerminalInfo[]> => ipcRenderer.invoke("terminal:list"),
    /** The terminal's latest output, to show before what comes next. */
    attach: (id: string): Promise<string> => ipcRenderer.invoke("terminal:attach", id),
    write: (id: string, data: string): void => ipcRenderer.send("terminal:write", id, data),
    resize: (id: string, cols: number, rows: number): void =>
      ipcRenderer.send("terminal:resize", id, cols, rows),
    seen: (id: string): Promise<void> => ipcRenderer.invoke("terminal:seen", id),
    close: (id: string): Promise<void> => ipcRenderer.invoke("terminal:close", id),
    onData(callback: (id: string, chunk: string) => void): () => void {
      const listener = (_event: IpcRendererEvent, id: string, chunk: string) => callback(id, chunk);
      ipcRenderer.on("terminal:data", listener);
      return () => ipcRenderer.removeListener("terminal:data", listener);
    },
    onChanged(callback: (list: TerminalInfo[]) => void): () => void {
      const listener = (_event: IpcRendererEvent, list: TerminalInfo[]) => callback(list);
      ipcRenderer.on("terminal:changed", listener);
      return () => ipcRenderer.removeListener("terminal:changed", listener);
    },
  },
};

export type OpenfleetApi = typeof api;

contextBridge.exposeInMainWorld("openfleet", api);
