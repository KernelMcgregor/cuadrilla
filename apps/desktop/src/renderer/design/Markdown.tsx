// Text that is Markdown, drawn (ADR 0027): GitHub Flavored Markdown, wherever the text's source is
// Markdown. Which texts those are is the spec's rule, never a guess from the characters. It builds
// elements and never HTML: a tag in the text shows as written, so nothing in it is hidden from you.

import { memo } from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

import { isImageAddress, isOutsideLink } from "../../main/links";

/** Whether a file's text is Markdown: its name says so. */
export const isMarkdownFile = (path: string) => /\.md$/i.test(path);

/** What makes a block. In a line of text none of it does: a step "2. Build" keeps its number. */
const BLOCKS = [
  "blockQuote",
  "codeFenced",
  "codeIndented",
  "definition",
  "gfmFootnoteDefinition",
  "headingAtx",
  "htmlFlow",
  "list",
  "setextUnderline",
  "table",
  "thematicBreak",
];

function remarkInline(this: { data(): object }) {
  const data = this.data() as { micromarkExtensions?: object[] };
  (data.micromarkExtensions ??= []).push({ disable: { null: BLOCKS } });
}

/** Nothing that draws nothing: a link's or a footnote's definition stands as it is written. */
function remarkWhole(this: { data(): object }) {
  const data = this.data() as { micromarkExtensions?: object[] };
  (data.micromarkExtensions ??= []).push({ disable: { null: ["definition", "gfmFootnoteDefinition"] } });
}

interface Node {
  type: string;
  depth?: number;
  value?: string;
  children?: Node[];
  data?: { hProperties?: object };
}

/** Says how deep each heading is among the text's own, from 3, under the view's: a text may start
 *  with `##` or go from `#` to `###`, and a screen reader's outline skips no level. */
function remarkOutline() {
  return (tree: Node) => {
    const above: number[] = [];
    const visit = (node: Node) => {
      if (node.type === "heading" && node.depth !== undefined) {
        while (above.length > 0 && above[above.length - 1] >= node.depth) above.pop();
        above.push(node.depth);
        node.data = { ...node.data, hProperties: { ariaLevel: Math.min(6, 2 + above.length) } };
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

/** Writes the text and the code in a line as `shown` has them. A block of code stays as it is: it
 *  is there to be copied. */
function remarkShown({ shown }: { shown?: (text: string) => string }) {
  return (tree: Node) => {
    if (shown === undefined) return;
    const visit = (node: Node) => {
      if ((node.type === "text" || node.type === "inlineCode") && node.value !== undefined) {
        node.value = shown(node.value);
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

type Plugins = NonNullable<Options["remarkPlugins"]>;
/** A line's end is what the element around it makes of one (`white-space`). */
const INLINE: Plugins = [remarkGfm, remarkInline];
/** As GitHub draws a comment: a line's end is one. */
const TEXT: Plugins = [remarkGfm, remarkBreaks, remarkOutline];
/** As GitHub draws a file: a line's end is a space. */
const FILE: Plugins = [remarkGfm, remarkOutline];

/** A heading under those of the view, whose styles for `h3` and the like must not reach it. */
const heading =
  (level: number): Components["h1"] =>
  ({ children, "aria-level": depth }) => (
    <div className="md-title" data-level={level} role="heading" aria-level={depth ?? 3}>
      {children}
    </div>
  );

const BLOCK: Components = {
  h1: heading(1),
  h2: heading(2),
  h3: heading(3),
  h4: heading(4),
  h5: heading(5),
  h6: heading(6),
  // The window opens it in the browser (main/index.ts). Its address is its tooltip.
  a: ({ href, children }) =>
    href ? (
      <a href={href} title={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  img: ({ src, alt }) =>
    src ? (
      <img src={src} alt={alt ?? ""} loading="lazy" referrerPolicy="no-referrer" />
    ) : (
      <span>{alt}</span>
    ),
  input: ({ checked }) => <TaskBox done={checked === true} />,
  pre: ({ children }) => <pre tabIndex={0}>{children}</pre>,
};
const LINE: Components = { ...BLOCK, p: ({ children }) => <>{children}</> };
/** Inside a button, which holds no link. */
const UNLINKED: Components = { ...LINE, a: ({ children }) => <span>{children}</span> };

const address = (url: string, key: string) =>
  (key === "src" ? isImageAddress(url) : isOutsideLink(url)) ? url : "";

export function TaskBox({ done }: { done: boolean }) {
  return <input type="checkbox" checked={done} disabled readOnly aria-label={done ? "Done" : "To do"} />;
}

export const Markdown = memo(function Markdown({
  text,
  inline = false,
  links = true,
  file = false,
  whole = false,
  shorten,
}: {
  text: string;
  /** Part of a line: bold, code, links and the like, with no element around it. */
  inline?: boolean;
  /** False inside a button. Only with `inline`. */
  links?: boolean;
  /** It is a file's text, where a line's end is a space. */
  file?: boolean;
  /** You confirm this text: what Markdown leaves out of sight shows as it is written. */
  whole?: boolean;
  /** How the paths in it are written (chat/paths.ts). */
  shorten?: (text: string) => string;
}) {
  const plugins = (own: Plugins): Plugins => [...own, [remarkShown, { shown: shorten }]];
  if (inline) {
    return (
      <ReactMarkdown remarkPlugins={plugins(INLINE)} components={links ? LINE : UNLINKED} urlTransform={address}>
        {text}
      </ReactMarkdown>
    );
  }
  return (
    <div className="ui-markdown">
      <ReactMarkdown remarkPlugins={plugins([...(file ? FILE : TEXT), ...(whole ? [remarkWhole] : [])])} components={BLOCK} urlTransform={address}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
