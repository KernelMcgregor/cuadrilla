// A Markdown text edited as it will look (MDXEditor, docs/design/ 38). Loaded only when a skill is
// edited: it is large. What it writes goes through putBack.ts before it is saved.

import "@mdxeditor/editor/style.css";

import { $createHeadingNode } from "@lexical/rich-text";
import {
  activeEditor$,
  addSyntaxExtension$,
  addTopAreaChild$,
  applyFormat$,
  applyListType$,
  codeBlockPlugin,
  convertSelectionToNode$,
  currentBlockType$,
  currentFormat$,
  currentListType$,
  headingsPlugin,
  insertCodeBlock$,
  insertTable$,
  IS_BOLD,
  IS_CODE,
  IS_ITALIC,
  lexical,
  linkDialogPlugin,
  linkPlugin,
  listsPlugin,
  markdown$,
  markdownShortcutPlugin,
  MDXEditor,
  openLinkEditDialog$,
  quotePlugin,
  realmPlugin,
  rootEditor$,
  tablePlugin,
  thematicBreakPlugin,
  useCellValues,
  useCodeBlockEditorContext,
  usePublisher,
  useRealm,
  type CodeBlockEditorProps,
} from "@mdxeditor/editor";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Icon } from "../design/Icon";
import { NO_HTML, sameMeaning } from "./putBack";

export default function Writing({
  text,
  onChange,
  onUnfit,
}: {
  /** As it opens; later changes are the editor's own. */
  text: string;
  onChange(text: string): void;
  /** The text holds something it can't: it would be lost. */
  onUnfit(text: string): void;
}) {
  const [opened] = useState(text);
  const unfit = useRef(false);
  const give = () => {
    if (!unfit.current) onUnfit(opened);
    unfit.current = true;
  };
  // The editor takes them once, as it opens.
  const [plugins] = useState(() => [
    headingsPlugin(),
    listsPlugin(),
    quotePlugin(),
    thematicBreakPlugin(),
    linkPlugin(),
    linkDialogPlugin({ showLinkTitleField: false }),
    tablePlugin({ tablePipeAlign: false }),
    codeBlockPlugin({
      codeBlockEditorDescriptors: [{ match: () => true, priority: 0, Editor: CodeBlock }],
    }),
    markdownShortcutPlugin(),
    ownPlugin({ text: opened, onUnfit: give }),
  ]);
  return (
    <MDXEditor
      className="skill-writing"
      contentEditableClassName="ui-markdown"
      markdown={opened}
      plugins={plugins}
      suppressHtmlProcessing
      toMarkdownOptions={{ bullet: "-", emphasis: "*", listItemIndent: "one", rule: "-" }}
      translation={(key, said, values = {}) =>
        key === "contentArea.editableMarkdown"
          ? "Text"
          : Object.entries(values).reduce((all, [name, value]) => all.replaceAll(`{{${name}}}`, String(value)), said)
      }
      onError={give}
      onChange={onChange}
    />
  );
}

/** For a screen reader: MDXEditor gives a table's cells, and two of its buttons, no name. */
function nameTables(root: HTMLElement) {
  for (const table of root.querySelectorAll("table")) {
    table.querySelector("tbody [rowspan] > button")?.setAttribute("aria-label", "Add a column");
    table.querySelector("tfoot button")?.setAttribute("aria-label", "Add a row");
    for (const tools of table.querySelectorAll("thead th, tfoot th, tbody [data-tool-cell]"))
      tools.setAttribute("role", "presentation");
    [...table.querySelectorAll("tbody > tr")].forEach((row, y) =>
      row.querySelectorAll("[contenteditable]").forEach((cell, x) =>
        cell.setAttribute("aria-label", `Row ${y + 1}, column ${x + 1}`),
      ),
    );
  }
}

/** The toolbar, HTML as text, and a look, once open, at whether the text comes out of the editor as
 *  it went in. */
const ownPlugin = realmPlugin<{ text: string; onUnfit(): void }>({
  init(realm, params) {
    const { text, onUnfit } = params!;
    function Check() {
      const own = useRealm();
      useEffect(() => {
        // The editor writes its text when something changed.
        own.getValue(rootEditor$)?.update(() => lexical.$getRoot().markDirty(), { discrete: true });
        if (!sameMeaning(text, own.getValue(markdown$))) onUnfit();
        const root = own.getValue(rootEditor$)?.getRootElement();
        if (!root) return;
        nameTables(root);
        const watch = new MutationObserver(() => nameTables(root));
        watch.observe(root, { childList: true, subtree: true });
        return () => watch.disconnect();
        // Once: the text it opened with.
      }, []);
      return null;
    }
    realm.pub(addSyntaxExtension$, NO_HTML);
    realm.pub(addTopAreaChild$, Tools);
    realm.pub(addTopAreaChild$, Check);
  },
});

function Tools() {
  const [editor, format, block, list] = useCellValues(
    activeEditor$,
    currentFormat$,
    currentBlockType$,
    currentListType$,
  );
  const formatAs = usePublisher(applyFormat$);
  const listAs = usePublisher(applyListType$);
  const turnInto = usePublisher(convertSelectionToNode$);
  const addTable = usePublisher(insertTable$);
  const addCode = usePublisher(insertCodeBlock$);
  const link = usePublisher(openLinkEditDialog$);

  const heading = (tag: "h2" | "h3") =>
    turnInto(() => (block === tag ? lexical.$createParagraphNode() : $createHeadingNode(tag)));
  /** On an empty line a block of code, else code in the line. */
  function code() {
    const empty = editor?.getEditorState().read(() => {
      const selection = lexical.$getSelection();
      if (!lexical.$isRangeSelection(selection) || !selection.isCollapsed()) return false;
      return selection.anchor.getNode().getTextContent() === "";
    });
    if (empty) addCode({});
    else formatAs("code");
  }

  /** `said`: what is on the button, when that is text: its name starts with it. */
  const tool = (name: string, face: ReactNode, use: () => void, on?: boolean, said?: string) => (
    <button
      type="button"
      aria-label={said === undefined ? name : `${said} ${name}`}
      title={name}
      aria-pressed={on}
      // The text keeps its selection.
      onMouseDown={(event) => event.preventDefault()}
      onClick={use}
    >
      {face}
    </button>
  );
  return (
    <div className="skill-tools" role="toolbar" aria-label="Formatting">
      {tool("Bold", <b>B</b>, () => formatAs("bold"), (format & IS_BOLD) !== 0)}
      {tool("Italic", <i>I</i>, () => formatAs("italic"), (format & IS_ITALIC) !== 0)}
      {tool("Heading 2", <b>H2</b>, () => heading("h2"), block === "h2", "H2")}
      {tool("Heading 3", <b>H3</b>, () => heading("h3"), block === "h3", "H3")}
      {tool("Bulleted list", <span className="skill-glyph">•</span>, () => listAs(list === "bullet" ? "" : "bullet"), list === "bullet")}
      {tool("Numbered list", "1.", () => listAs(list === "number" ? "" : "number"), list === "number", "1.")}
      {tool("Table", <span className="skill-glyph">⊞</span>, () => addTable({ rows: 3, columns: 2 }))}
      {tool("Code", <code>{"</>"}</code>, code, (format & IS_CODE) !== 0)}
      {tool("Link", <Icon name="link" size="sm" />, () => link())}
    </div>
  );
}

/** A block of code: its text alone. Its language stays, and is changed in the Markdown. */
function CodeBlock({ code, language, focusEmitter }: CodeBlockEditorProps) {
  const { setCode, lexicalNode, parentEditor } = useCodeBlockEditorContext();
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => focusEmitter.subscribe(() => box.current?.focus()), [focusEmitter]);
  // Undone from outside it; while you type in it, the box is ahead of `code`.
  useEffect(() => {
    if (box.current !== null && box.current !== document.activeElement) box.current.value = code;
  }, [code]);
  const leave = (how: () => void) => {
    parentEditor.update(how);
    setTimeout(() => parentEditor.focus());
  };
  return (
    <textarea
      ref={box}
      className="skill-code"
      aria-label={language === "" ? "Code" : `Code: ${language}`}
      rows={1}
      spellCheck={false}
      defaultValue={code}
      onChange={(event) => setCode(event.target.value)}
      onKeyDown={(event) => {
        // The keys are the box's, not the text's around it.
        event.stopPropagation();
        const { value, selectionStart, selectionEnd } = event.currentTarget;
        const at = selectionStart === selectionEnd ? selectionStart : null;
        if (event.key === "Backspace" && value === "") {
          event.preventDefault();
          leave(() => {
            lexicalNode.selectNext();
            lexicalNode.remove();
          });
        } else if (event.key === "Escape" || (event.key === "ArrowDown" && at === value.length)) {
          event.preventDefault();
          leave(() => void lexicalNode.selectNext());
        } else if (event.key === "ArrowUp" && at === 0) {
          event.preventDefault();
          leave(() => void lexicalNode.selectPrevious());
        }
      }}
    />
  );
}
