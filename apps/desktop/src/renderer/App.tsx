import { useEffect, useState } from "react";

import type { Folder } from "../main/folders";
import type { OpenfleetApi } from "../preload";
import { Shell } from "./layout/Shell";
import { StatusBar } from "./layout/StatusBar";
import { Welcome } from "./welcome/Welcome";

declare global {
  interface Window {
    openfleet: OpenfleetApi;
  }
}

/** The window's folder: undefined until the main process has said, null while it has none. */
function useFolder(): Folder | null | undefined {
  const [folder, setFolder] = useState<Folder | null | undefined>(undefined);
  useEffect(() => {
    const unsubscribe = window.openfleet.folder.onChanged(setFolder);
    window.openfleet.folder.current().then((current) => setFolder((seen) => seen ?? current));
    return unsubscribe;
  }, []);
  return folder;
}

export function App() {
  const folder = useFolder();
  const name = folder?.name;
  useEffect(() => {
    document.title = name === undefined ? "cuadrilla" : `${name} · cuadrilla`;
  }, [name]);
  if (folder === undefined) return null;
  if (folder === null) return <Welcome />;
  return <Shell key={folder.path} folder={folder} statusBar={<StatusBar />} />;
}
