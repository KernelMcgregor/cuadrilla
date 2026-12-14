// What the UI may ask of the main process: the service's status, and its changes.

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
};

export type OpenfleetApi = typeof api;

contextBridge.exposeInMainWorld("openfleet", api);
