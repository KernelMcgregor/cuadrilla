// What the UI may ask of the main process: the service's status and its changes, and the
// layout saved for a repo.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

import type { ServiceStatus } from "../main/service";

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
};

export type OpenfleetApi = typeof api;

contextBridge.exposeInMainWorld("openfleet", api);
