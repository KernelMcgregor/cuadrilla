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
}

export interface Diff {
  show(texts: Shown): void;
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

  // It opens at the first change, with a line above it; a later text of the same file stays where you scrolled.
  let opened = false;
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
    // Where the lines end, for the gutter's hatching (styles.css).
    const end = view.getTopForLineNumber(modified.getLineCount()) + LINE_HEIGHT;
    host.style.setProperty("--lines-end", `${end}px`);
    if (opened || changes.length === 0) return;
    opened = true;
    const line = Math.max(1, changes[0].modifiedStartLineNumber - 1);
    view.setScrollTop(view.getTopForLineNumber(line));
  });

  return {
    show({ before, after }) {
      filled = true;
      if (original.getValue() !== before) original.setValue(before);
      if (modified.getValue() !== after) modified.setValue(after);
    },
    split(on) {
      editor.updateOptions({ renderSideBySide: on });
      evenOut();
    },
    dark: (on) => monaco.editor.setTheme(theme(on)),
    dispose() {
      compared.dispose();
      editor.dispose();
      for (const model of models) model.dispose();
    },
  };
}
