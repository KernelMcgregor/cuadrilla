// Monaco's diff editor (MIT; ADR 0022), read-only and in the design's colours. Loaded by
// DiffView.tsx when a file is first opened: nothing else imports it, so the window opens without
// it. Only the parts a diff needs: the editor, find, copy and the worker that compares the texts;
// none of its languages, as the design draws the code in one colour.

import * as monaco from "monaco-editor/editor/editor.api.js";
import "monaco-editor/editor/contrib/clipboard/browser/clipboard.js";
import "monaco-editor/editor/contrib/find/browser/findController.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";

import { tokenColour } from "../design/appearance";

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

const LINE_HEIGHT = 21;
/** A hunk's header (.diff-hunk in styles.css). */
const HEADER_HEIGHT = 31;
/** Between a header and the lines above and under it. */
const HEADER_GAP = 7;

/** `rgb(1, 2, 3)` as Monaco takes a colour. */
export function hex(colour: string): string {
  const parts = colour.match(/[\d.]+/g)?.slice(0, 3) ?? ["0", "0", "0"];
  return `#${parts.map((part) => Math.round(Number(part)).toString(16).padStart(2, "0")).join("")}`;
}

function theme(dark: boolean): string {
  const name = dark ? "cuadrilla-dark" : "cuadrilla-light";
  const colour = (token: `--${string}`) => hex(tokenColour(token));
  const none = "#00000000";
  monaco.editor.defineTheme(name, {
    base: dark ? "vs-dark" : "vs",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": colour("--surface"),
      "editor.foreground": colour("--text"),
      "editorGutter.background": colour("--surface"),
      "editorLineNumber.foreground": colour("--text-faint"),
      "editorLineNumber.activeForeground": colour("--text-faint"),
      "diffEditor.insertedLineBackground": colour("--diff-add"),
      "diffEditor.removedLineBackground": colour("--diff-del"),
      "diffEditorGutter.insertedLineBackground": colour("--diff-add"),
      "diffEditorGutter.removedLineBackground": colour("--diff-del"),
      "diffEditor.insertedTextBackground": none,
      "diffEditor.removedTextBackground": none,
      "diffEditor.border": none,
      "scrollbar.shadow": none,
      focusBorder: none,
    },
  });
  return name;
}

export interface Shown {
  before: string;
  after: string;
  /** The headers of its hunks, `@@ -14,3 +14,5 @@`, to leave a place for above each. */
  hunks?: readonly string[];
}

export interface Diff {
  /** Gives the place above each hunk, for its header to be drawn in: the same ones each time. */
  show(shown: Shown): HTMLElement[];
  split(on: boolean): void;
  dark(on: boolean): void;
  dispose(): void;
}

/** The lines from `start` to `end` as git counts them: Monaco has one more, empty, after the end of
 *  the last line. An `end` of 0: none on that side. */
function linesIn(model: monaco.editor.ITextModel, start: number, end: number): number {
  if (end === 0) return 0;
  const last = model.getLineCount();
  return end - start + 1 - (end === last && model.getLineLength(last) === 0 ? 1 : 0);
}

/** The lines a hunk comes after, before and after the change; null for a header git doesn't write. */
export function hunkAfter(header: string): [before: number, after: number] | null {
  const at = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header);
  if (at === null) return null;
  // With no lines on a side, git counts from the line before.
  const after = (start: string, count?: string) => Number(start) - (count === "0" ? 0 : 1);
  return [after(at[1], at[2]), after(at[3], at[4])];
}

/** Draws a file's diff in `host`. `onCounts`: its lines added and removed, once compared. */
export function createDiff(
  host: HTMLElement,
  options: { label: string; split: boolean; dark: boolean },
  onCounts: (counts: { added: number; removed: number }) => void,
): Diff {
  const style = getComputedStyle(host);
  const editor = monaco.editor.createDiffEditor(host, {
    theme: theme(options.dark),
    automaticLayout: true,
    readOnly: true,
    domReadOnly: true,
    originalEditable: false,
    // Tab goes on to the next control: nothing is typed here.
    tabFocusMode: true,
    renderSideBySide: options.split,
    useInlineViewWhenSpaceIsLimited: false,
    enableSplitViewResizing: false,
    ignoreTrimWhitespace: false,
    renderIndicators: false,
    renderMarginRevertIcon: false,
    renderGutterMenu: false,
    renderOverviewRuler: false,
    fontFamily: style.fontFamily,
    fontSize: Number.parseFloat(style.fontSize),
    fontLigatures: false,
    lineHeight: LINE_HEIGHT,
    lineNumbersMinChars: 5,
    lineDecorationsWidth: 13,
    // The end of the last line is no line of its own.
    renderFinalNewline: "off",
    glyphMargin: false,
    folding: false,
    minimap: { enabled: false },
    contextmenu: false,
    links: false,
    guides: { indentation: false },
    renderLineHighlight: "none",
    overviewRulerLanes: 0,
    stickyScroll: { enabled: false },
    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
  });
  const models = [monaco.editor.createModel("", "plaintext"), monaco.editor.createModel("", "plaintext")];
  const [original, modified] = models;
  editor.setModel({ original, modified });

  // Whenever its options change, the diff editor gives the left side a wider gutter and a scrollbar
  // of its own, and both sides no name.
  const evenOut = () => {
    editor.getOriginalEditor().updateOptions({
      ariaLabel: `${options.label}, before`,
      glyphMargin: false,
      scrollbar: { vertical: "hidden" },
    });
    editor.getModifiedEditor().updateOptions({ ariaLabel: `${options.label}, after` });
  };
  evenOut();

  // Each hunk has a band across both sides, a zone of each side's editor. Its header goes over the
  // two, in a layer of the host's, as what is in a zone can't be reached with the keyboard.
  const layer = host.appendChild(document.createElement("div"));
  layer.className = "diff-hunks";
  const places: HTMLElement[] = [];
  const zones = [
    { view: editor.getOriginalEditor(), ids: [] as string[] },
    { view: editor.getModifiedEditor(), ids: [] as string[] },
  ];
  /** The gap over a header: none at the top of the file. */
  const gapOver = (header: string) => (hunkAfter(header)?.[1] === 0 ? 0 : HEADER_GAP);
  const band = (gap: number) => {
    const node = document.createElement("div");
    node.className = "diff-hunk-zone";
    const inside = node.appendChild(document.createElement("div"));
    inside.className = "diff-hunk-band";
    inside.style.marginTop = `${gap}px`;
    return node;
  };
  const drawHunks = (headers: readonly string[]) => {
    host.toggleAttribute("data-hunks", headers.length > 0);
    while (places.length > headers.length) places.pop()?.remove();
    while (places.length < headers.length) {
      const place = layer.appendChild(document.createElement("div"));
      place.className = "diff-hunk";
      const index = places.push(place) - 1;
      // Tabbed to while it is scrolled away.
      place.addEventListener("focusin", () => reveal(index));
    }
    zones.forEach(({ view, ids }, side) =>
      view.changeViewZones((accessor) => {
        for (const id of ids.splice(0)) accessor.removeZone(id);
        headers.forEach((header, index) => {
          const after = hunkAfter(header);
          if (after === null) return;
          const place = places[index];
          const gap = gapOver(header);
          ids.push(
            accessor.addZone({
              afterLineNumber: after[side],
              // Before the removed lines that the inline view puts at the same line.
              ordinal: 0,
              heightInPx: gap + HEADER_HEIGHT + HEADER_GAP,
              domNode: band(gap),
              marginDomNode: band(gap),
              suppressMouseDown: true,
              // Far above, when it is scrolled away: clipped, and still there to tab to.
              onDomNodeTop:
                side === 1
                  ? (top) => (place.style.top = `${Math.max(top + gap, -100)}px`)
                  : undefined,
            }),
          );
        });
      }),
    );
  };
  let headers: readonly string[] = [];
  /** Whether it went to the first change, as it does when it opens. */
  let opened = false;
  const reveal = (index: number) => {
    // You are somewhere already: it no longer goes to the first change once it is compared.
    opened = true;
    const header = headers[index] ?? "";
    const view = editor.getModifiedEditor();
    const top = view.getTopForLineNumber((hunkAfter(header)?.[1] ?? 0) + 1, true) + gapOver(header);
    const from = view.getScrollTop();
    if (top < from || top + HEADER_HEIGHT > from + view.getLayoutInfo().height) view.setScrollTop(top);
  };
  // The rest of a header lets the pointer through to the editor; its button can't.
  layer.addEventListener(
    "wheel",
    (event) => {
      const view = editor.getModifiedEditor();
      view.setScrollTop(view.getScrollTop() + event.deltaY);
    },
    { passive: true },
  );
  // Where the lines end, for the gutter's hatching (styles.css).
  const markEnd = () => {
    const end = editor.getModifiedEditor().getTopForLineNumber(modified.getLineCount()) + LINE_HEIGHT;
    host.style.setProperty("--lines-end", `${end}px`);
  };

  // It opens at the first change, with a line above it; a later text of the same file stays where you scrolled.
  let filled = false;
  const compared = editor.onDidUpdateDiff(() => {
    const changes = editor.getLineChanges();
    if (changes === null || !filled) return;
    let [added, removed] = [0, 0];
    for (const change of changes) {
      added += linesIn(modified, change.modifiedStartLineNumber, change.modifiedEndLineNumber);
      removed += linesIn(original, change.originalStartLineNumber, change.originalEndLineNumber);
    }
    onCounts({ added, removed });
    const view = editor.getModifiedEditor();
    markEnd();
    if (opened || changes.length === 0) return;
    opened = true;
    const line = Math.max(1, changes[0].modifiedStartLineNumber - 1);
    // And its hunk's header over that.
    const gap = headers.length > 0 ? gapOver(headers[0]) : 0;
    view.setScrollTop(view.getTopForLineNumber(line, true) + gap);
  });

  return {
    show({ before, after, hunks = [] }) {
      filled = true;
      const same = original.getValue() === before && modified.getValue() === after;
      if (original.getValue() !== before) original.setValue(before);
      if (modified.getValue() !== after) modified.setValue(after);
      if (!same || hunks.join("\n") !== headers.join("\n")) {
        headers = hunks;
        drawHunks(hunks);
        markEnd();
      }
      return [...places];
    },
    split(on) {
      editor.updateOptions({ renderSideBySide: on });
      evenOut();
    },
    dark: (on) => monaco.editor.setTheme(theme(on)),
    dispose() {
      compared.dispose();
      editor.dispose();
      layer.remove();
      for (const model of models) model.dispose();
    },
  };
}
