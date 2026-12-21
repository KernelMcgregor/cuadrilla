// The preview's tabs from the main process (src/main/previews.ts): its list at once, then each
// change.

import { useEffect, useState } from "react";

import type { PreviewTab } from "../../main/previews";

export function usePreviewTabs(): PreviewTab[] {
  const preview = window.openfleet.preview;
  const [tabs, setTabs] = useState<PreviewTab[]>([]);

  useEffect(() => {
    let pushed = false;
    const stop = preview.onTabs((next) => {
      pushed = true;
      setTabs(next);
    });
    preview
      .list()
      .then((first) => {
        if (!pushed) setTabs(first);
      })
      .catch(() => {});
    return stop;
  }, [preview]);

  return tabs;
}
