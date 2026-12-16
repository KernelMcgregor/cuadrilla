// What the UI may ask of the main process: the service's status and its changes, the layout
// saved for a repo, agentd's routes and live state, and the browser preview's tabs.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

import type { Method } from "../main/agentd";
import type { PreviewLog } from "../main/previewLog";
import type { PreviewTab, Rect, Size } from "../main/previews";
import type { ServiceStatus } from "../main/service";

type CallResult = { ok: true; data: unknown } | { ok: false; error: string };

/** A call that answers with a CallResult: its data, or a thrown error with its message. */
async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const result: CallResult = await ipcRenderer.invoke(channel, ...args);
  if (!result.ok) throw new Error(result.error);
  return result.data as T;
}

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
    call: (method: Method, path: string, body?: unknown): Promise<unknown> =>
      invoke("agentd:call", method, path, body),
    /** The last live state (the body of `/api/state`), or null before the first. */
    current: (): Promise<unknown> => ipcRenderer.invoke("agentd:current"),
    onState(callback: (state: unknown) => void): () => void {
      const listener = (_event: IpcRendererEvent, state: unknown) => callback(state);
      ipcRenderer.on("agentd:state", listener);
      return () => ipcRenderer.removeListener("agentd:state", listener);
    },
  },
  /** The browser preview's tabs, kept by the main process (src/main/previews.ts). Each call
   *  throws with the main process's message when it fails: a URL it won't open, say. */
  preview: {
    list: (): Promise<PreviewTab[]> => invoke("preview:list"),
    /** A new tab on the worktree's session, in front; its id. */
    open: (worktree: string, url?: string): Promise<string> =>
      invoke("preview:open", worktree, url),
    navigate: (id: string, url: string): Promise<void> => invoke("preview:navigate", id, url),
    back: (id: string): Promise<void> => invoke("preview:back", id),
    forward: (id: string): Promise<void> => invoke("preview:forward", id),
    reload: (id: string): Promise<void> => invoke("preview:reload", id),
    select: (id: string): Promise<void> => invoke("preview:select", id),
    close: (id: string): Promise<void> => invoke("preview:close", id),
    /** What the tab's page has logged and fetched: text, to be shown as text. */
    log: (id: string): Promise<PreviewLog> => invoke("preview:log", id),
    clearLog: (id: string): Promise<void> => invoke("preview:clearLog", id),
    /** Lets the agent use the tab through its browser tools, or stops letting it. */
    share: (id: string, agent: string): Promise<void> => invoke("preview:share", id, agent),
    unshare: (id: string, agent: string): Promise<void> => invoke("preview:unshare", id, agent),
    /** Shows the active tab over `area` (window coordinates), at `device`'s size or filling it. */
    place: (area: Rect, device: Size | null): Promise<void> =>
      invoke("preview:place", area, device),
    /** Takes the preview off the window until the next `place`. */
    hide: (): Promise<void> => invoke("preview:hide"),
    onTabs(callback: (tabs: PreviewTab[]) => void): () => void {
      const listener = (_event: IpcRendererEvent, tabs: PreviewTab[]) => callback(tabs);
      ipcRenderer.on("preview:tabs", listener);
      return () => ipcRenderer.removeListener("preview:tabs", listener);
    },
    /** The ids of the tabs whose logs changed, a few times a second at most. */
    onLogged(callback: (ids: string[]) => void): () => void {
      const listener = (_event: IpcRendererEvent, ids: string[]) => callback(ids);
      ipcRenderer.on("preview:logged", listener);
      return () => ipcRenderer.removeListener("preview:logged", listener);
    },
  },
};

export type OpenfleetApi = typeof api;

contextBridge.exposeInMainWorld("openfleet", api);
