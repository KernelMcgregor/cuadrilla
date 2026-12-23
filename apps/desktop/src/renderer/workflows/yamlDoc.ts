// The workflow file's text kept as the source of truth while the canvas edits it. An edit is
// plain data to plain data; `patch` writes the new data back into the parsed document, changing
// only the nodes whose values changed, so the file's comments, key order, quoting and flow style
// stay where they were. Steps are matched by `id`, so a step moved or removed keeps its own
// comments. Pure functions over text.

import { isMap, isScalar, isSeq, parseDocument, type Document, type Node as YamlNode } from "yaml";

export interface Parsed {
  /** null for text that is no YAML mapping. */
  data: Record<string, unknown> | null;
  /** Why the text does not parse, with its line; null when it does. */
  error: string | null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function parse(text: string): Parsed {
  const doc: Document = parseDocument(text);
  if (doc.errors.length > 0) {
    const first = doc.errors[0];
    const line = first.linePos?.[0].line;
    const reason = first.message.split("\n")[0];
    return { data: null, error: line ? `not valid YAML (line ${line}): ${reason}` : reason };
  }
  const data: unknown = doc.toJS();
  if (data === null || data === undefined) return { data: {}, error: null };
  if (!isObject(data)) return { data: null, error: "the file must be a YAML mapping" };
  return { data, error: null };
}

/** `text` with `next` written into it. Text that does not parse is written anew. */
export function patch(text: string, next: Record<string, unknown>): string {
  const doc: Document = parseDocument(text);
  if (doc.errors.length > 0 || !isMap(doc.contents)) {
    if (doc.errors.length > 0 || doc.contents !== null) return fresh(next);
    doc.contents = doc.createNode(next);
    return doc.toString();
  }
  // Flow collections written `{a: 1}` stay so; `{ a: 1 }` is the library's own style.
  const options = { flowCollectionPadding: /[{[] \S/.test(text) };
  const before = doc.toString(options);
  doc.contents = merge(doc, doc.contents, next) as typeof doc.contents;
  return keepUnchanged(text, before, doc.toString(options));
}

function fresh(next: Record<string, unknown>): string {
  const doc: Document = parseDocument("");
  doc.contents = doc.createNode(next);
  return doc.toString();
}

/** `after`, except that every run of lines the edit left alone comes from `text` as written:
 * the library writes the whole file anew (a long description folded at its own width), and
 * `before` is that rewrite of the file without the edit. */
function keepUnchanged(text: string, before: string, after: string): string {
  if (before === after) return text;
  const original = text.split("\n");
  const old = before.split("\n");
  const fresh = after.split("\n");
  // Lines of `before` that are the same in the original file and in the edited one.
  const asWritten = new Map(matches(original, old).map(([o, b]) => [b, o]));
  const anchors: [number, number, number][] = [[-1, -1, -1]];
  for (const [b, f] of matches(old, fresh)) {
    const o = asWritten.get(b);
    if (o !== undefined && o > anchors[anchors.length - 1][0]) anchors.push([o, b, f]);
  }
  anchors.push([original.length, old.length, fresh.length]);
  const out: string[] = [];
  for (let n = 1; n < anchors.length; n += 1) {
    const [o0, b0, f0] = anchors[n - 1];
    const [o1, b1, f1] = anchors[n];
    const was = old.slice(b0 + 1, b1);
    const now = fresh.slice(f0 + 1, f1);
    const same = was.length === now.length && was.every((line, i) => line === now[i]);
    out.push(...(same ? original.slice(o0 + 1, o1) : now));
    if (n < anchors.length - 1) out.push(original[o1]);
  }
  return out.join("\n");
}

/** The pairs of equal lines in a longest common subsequence of `a` and `b`. */
function matches(a: string[], b: string[]): [number, number][] {
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i += 1;
    else j += 1;
  }
  return pairs;
}

/** `node` changed to hold `next`: the same node where it can be, so its comments stay. */
function merge(doc: Document, node: unknown, next: unknown): YamlNode {
  if (isMap(node) && isObject(next)) {
    for (const pair of [...node.items]) {
      const key = isScalar(pair.key) ? pair.key.value : pair.key;
      if (!(String(key) in next)) node.delete(pair.key);
    }
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined) {
        node.delete(key);
        continue;
      }
      const pair = node.items.find(
        (each) => String(isScalar(each.key) ? each.key.value : each.key) === key,
      );
      if (pair) pair.value = merge(doc, pair.value, value);
      else node.set(doc.createNode(key), created(doc, node, value));
    }
    return node;
  }
  if (isSeq(node) && Array.isArray(next)) {
    const ids = (items: unknown[]) => items.map((item) => (isObject(item) ? item.id : undefined));
    const old = node.items;
    const oldIds = old.map((item) => (isMap(item) ? item.get("id") : undefined));
    const newIds = ids(next);
    const byId = newIds.every((id) => typeof id === "string") && oldIds.some((id) => id);
    node.items = next.map((value, index) => {
      // A step whose id changed is still the one at its place, if no other step took its id.
      const renamed = !newIds.includes(oldIds[index]) ? old[index] : undefined;
      const match = byId ? (old[oldIds.indexOf(newIds[index])] ?? renamed) : old[index];
      return match === undefined ? created(doc, node, value) : merge(doc, match, value);
    });
    return node;
  }
  if (isScalar(node) && !isObject(next) && !Array.isArray(next)) {
    if (node.value !== next) {
      node.value = next;
      // A value of another kind is written in the plain style that suits it.
      if (typeof next !== "string") node.type = undefined;
    }
    return node;
  }
  const made = doc.createNode(next) as YamlNode;
  if (node && typeof node === "object" && "comment" in node) {
    const old = node as YamlNode;
    made.commentBefore = old.commentBefore;
    made.comment = old.comment;
  }
  return made;
}

/** A new node for a value added inside `parent`; in a flow collection, a flow one. */
function created(doc: Document, parent: YamlNode, value: unknown): YamlNode {
  const made = doc.createNode(value) as YamlNode;
  if ((isMap(parent) || isSeq(parent)) && parent.flow && (isMap(made) || isSeq(made))) {
    made.flow = true;
  }
  return made;
}
