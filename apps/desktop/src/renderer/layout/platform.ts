// What the stylesheet has to know of the window, on the root element. On macOS the window's
// buttons sit in the top bar (main/index.ts), which leaves them room (`data-platform`), but not
// in full screen, where macOS hides them (`data-full-screen`).

import { mac } from "../palette/keys";

export function markWindow(): void {
  const root = document.documentElement;
  if (!mac()) return;
  root.dataset.platform = "mac";
  const mark = (full: boolean) => root.toggleAttribute("data-full-screen", full);
  let told = false;
  window.openfleet.folder.onFullScreen((full) => {
    told = true;
    mark(full);
  });
  window.openfleet.folder.isFullScreen().then(
    (full) => told || mark(full), // what was pushed meanwhile is newer
    () => {},
  );
}
