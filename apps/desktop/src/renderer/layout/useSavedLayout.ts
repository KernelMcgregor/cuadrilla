// The repo's layout: loaded from the main process once, then saved there 300 ms after the last
// change (and at once when the window closes). Whatever view was open last, it opens on Chats,
// where New chat waits.

import { useEffect, useRef, useState } from "react";

import { parseLayout, showView, type Layout } from "./model";

const SAVE_DELAY_MS = 300;

export function useSavedLayout(
  repo: string,
): [Layout | null, (update: (layout: Layout) => Layout) => void] {
  const [layout, setLayout] = useState<Layout | null>(null);
  // The JSON last loaded or saved, so an unchanged layout is not written back.
  const lastSaved = useRef<string | null>(null);

  useEffect(() => {
    let live = true;
    setLayout(null);
    window.openfleet.layout
      .load(repo)
      .catch(() => null)
      .then((stored) => {
        if (!live) return;
        const loaded = showView(parseLayout(stored), "chats");
        lastSaved.current = JSON.stringify(loaded);
        setLayout(loaded);
      });
    return () => {
      live = false;
    };
  }, [repo]);

  useEffect(() => {
    if (layout === null) return;
    const text = JSON.stringify(layout);
    if (text === lastSaved.current) return;
    const save = () => {
      lastSaved.current = text;
      window.openfleet.layout.save(repo, layout).catch((error: unknown) => {
        console.error("layout: not saved:", error);
      });
    };
    const timer = setTimeout(save, SAVE_DELAY_MS);
    const flush = () => {
      clearTimeout(timer);
      save();
    };
    window.addEventListener("beforeunload", flush);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("beforeunload", flush);
    };
  }, [repo, layout]);

  const update = (change: (layout: Layout) => Layout) =>
    setLayout((current) => (current === null ? current : change(current)));
  return [layout, update];
}
