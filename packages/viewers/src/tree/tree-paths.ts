import { NodeKind, nameOf, valueOf, type TreeModel } from './tree-model';

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** `.key` for a plain name and `['key']` for any other, with quote and backslash escaped. */
export function jsonKeyStep(key: string): string {
  if (IDENTIFIER.test(key)) return `.${key}`;
  return `['${key.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}']`;
}

function jsonStep(model: TreeModel, node: number): string {
  const parent = model.parent[node]!;
  if (model.kind[parent] === NodeKind.Array) return `[${model.index[node]}]`;
  return jsonKeyStep(nameOf(model, node));
}

/** The name an XML node has in a path, apart from its position among same-named siblings. */
function xmlTest(model: TreeModel, node: number): string {
  switch (model.kind[node]) {
    case NodeKind.Attribute:
      return `@${nameOf(model, node)}`;
    case NodeKind.Text:
    case NodeKind.CData:
      return 'text()';
    case NodeKind.Comment:
      return 'comment()';
    case NodeKind.Instruction:
      return `processing-instruction('${nameOf(model, node)}')`;
    case NodeKind.Doctype:
      return 'doctype()';
    default:
      return nameOf(model, node);
  }
}

/** Text and CDATA are both text() in a path. Elements match by name. Attributes need no position. */
function sameStep(model: TreeModel, a: number, b: number): boolean {
  const kindA = model.kind[a]!;
  const kindB = model.kind[b]!;
  if (kindA === NodeKind.Attribute || kindB === NodeKind.Attribute) return false;
  return xmlTest(model, a) === xmlTest(model, b);
}

function xmlStep(model: TreeModel, node: number): string {
  const test = xmlTest(model, node);
  if (model.kind[node] === NodeKind.Attribute) return test;
  let before = 0;
  let total = 0;
  for (let sibling = model.firstChild[model.parent[node]!]!; sibling >= 0;) {
    if (sameStep(model, sibling, node)) {
      total += 1;
      if (sibling < node) before += 1;
    }
    sibling = model.nextSibling[sibling]!;
  }
  return total > 1 ? `${test}[${before + 1}]` : test;
}

/** `/root/item[3]/@id` for XML, `$.items[2].id` for JSON. The document itself is `/` or `$`. */
export function pathOf(model: TreeModel, node: number): string {
  const steps: string[] = [];
  for (let at = node; at > 0; at = model.parent[at]!) {
    steps.push(model.format === 'xml' ? xmlStep(model, at) : jsonStep(model, at));
  }
  steps.reverse();
  if (model.format === 'xml') return `/${steps.join('/')}`;
  // A JSON document holds one value, and `$` is that value.
  return `$${steps.slice(1).join('')}`;
}

/** Longest text Copy value puts on the clipboard, in characters. */
export const COPY_LIMIT = 1024 * 1024;

export interface CopiedValue {
  readonly text: string;
  /** True when the value was longer than COPY_LIMIT and was cut. */
  readonly truncated: boolean;
}

/** The id after the last descendant of `node`, so its subtree is the ids from `node` to there. */
export function subtreeEnd(model: TreeModel, node: number): number {
  for (let at = node; at > 0; at = model.parent[at]!) {
    const next = model.nextSibling[at]!;
    if (next >= 0) return next;
  }
  return model.count;
}

interface JsonItem {
  readonly node: number;
  readonly depth: number;
  readonly first: boolean;
}

/** A JSON value as indented JSON text. Numbers stay as written. Built with a stack, not recursion. */
function jsonValueText(model: TreeModel, root: number): CopiedValue {
  const out: string[] = [];
  let length = 0;
  const work: (JsonItem | string)[] = [{ node: root, depth: 0, first: true }];
  const emit = (piece: string): void => {
    out.push(piece);
    length += piece.length;
  };
  while (work.length > 0 && length <= COPY_LIMIT) {
    const item = work.pop()!;
    if (typeof item === 'string') {
      emit(item);
      continue;
    }
    const { node, depth, first } = item;
    const kind = model.kind[node];
    const inObject = depth > 0 && model.kind[model.parent[node]!] === NodeKind.Object;
    const lead =
      (first ? '' : ',') +
      (depth > 0 ? `\n${'  '.repeat(depth)}` : '') +
      (inObject ? `${JSON.stringify(nameOf(model, node))}: ` : '');
    if (kind === NodeKind.Object || kind === NodeKind.Array) {
      const [open, close] = kind === NodeKind.Object ? ['{', '}'] : ['[', ']'];
      if (model.childCount[node] === 0) {
        emit(`${lead}${open}${close}`);
        continue;
      }
      emit(`${lead}${open}`);
      work.push(`\n${'  '.repeat(depth)}${close}`);
      const children: JsonItem[] = [];
      for (let child = model.firstChild[node]!; child >= 0; child = model.nextSibling[child]!) {
        children.push({ node: child, depth: depth + 1, first: children.length === 0 });
      }
      for (let i = children.length - 1; i >= 0; i -= 1) work.push(children[i]!);
    } else if (kind === NodeKind.String) {
      emit(`${lead}${JSON.stringify(valueOf(model, node))}`);
    } else {
      emit(`${lead}${valueOf(model, node)}`);
    }
  }
  const text = out.join('');
  return text.length > COPY_LIMIT
    ? { text: text.slice(0, COPY_LIMIT), truncated: true }
    : { text, truncated: false };
}

/** All the text inside an element, in order, without the markup. */
function xmlTextContent(model: TreeModel, element: number): CopiedValue {
  const parts: string[] = [];
  let length = 0;
  const end = subtreeEnd(model, element);
  for (let node = element + 1; node < end && length <= COPY_LIMIT; node += 1) {
    const kind = model.kind[node];
    if (kind === NodeKind.Text || kind === NodeKind.CData) {
      const piece = valueOf(model, node);
      parts.push(piece);
      length += piece.length;
    }
  }
  const text = parts.join('\n');
  return text.length > COPY_LIMIT
    ? { text: text.slice(0, COPY_LIMIT), truncated: true }
    : { text, truncated: false };
}

/**
 * What Copy value puts on the clipboard: a JSON value as JSON text, the text
 * inside an XML element, otherwise the node's own value as written.
 */
export function copyValue(model: TreeModel, node: number): CopiedValue {
  const kind = model.kind[node];
  if (kind === NodeKind.Object || kind === NodeKind.Array) return jsonValueText(model, node);
  if (kind === NodeKind.Element) return xmlTextContent(model, node);
  return { text: valueOf(model, node), truncated: false };
}

function childAt(model: TreeModel, parent: number, position: number): number {
  let child = model.firstChild[parent]!;
  for (let i = 0; i < position && child >= 0; i += 1) child = model.nextSibling[child]!;
  return child;
}

/** Splits `/a/b[2]/@c` at slashes outside quotes and brackets. */
function splitXmlPath(path: string): string[] | null {
  if (!path.startsWith('/')) return null;
  const steps: string[] = [];
  let current = '';
  let quote = false;
  for (const char of path.slice(1)) {
    if (char === "'") quote = !quote;
    if (char === '/' && !quote) {
      steps.push(current);
      current = '';
    } else current += char;
  }
  if (current !== '' || steps.length > 0) steps.push(current);
  return steps;
}

function findXmlStep(model: TreeModel, parent: number, step: string): number {
  const match = /^(.*?)(?:\[(\d+)\])?$/.exec(step);
  if (!match) return -1;
  const test = match[1]!;
  const position = match[2] === undefined ? 1 : Number(match[2]);
  let seen = 0;
  for (let child = model.firstChild[parent]!; child >= 0; child = model.nextSibling[child]!) {
    if (xmlTest(model, child) !== test) continue;
    seen += 1;
    if (seen === position) return child;
  }
  return -1;
}

type JsonStep = { readonly key: string } | { readonly position: number };

function splitJsonPath(path: string): JsonStep[] | null {
  if (!path.startsWith('$')) return null;
  const steps: JsonStep[] = [];
  let at = 1;
  while (at < path.length) {
    if (path[at] === '.') {
      const match = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(path.slice(at + 1));
      if (!match) return null;
      steps.push({ key: match[0] });
      at += 1 + match[0].length;
    } else if (path.startsWith("['", at)) {
      let key = '';
      let i = at + 2;
      for (; i < path.length; i += 1) {
        const char = path[i]!;
        if (char === '\\' && i + 1 < path.length) {
          key += path[i + 1];
          i += 1;
        } else if (char === "'") break;
        else key += char;
      }
      if (path.slice(i, i + 2) !== "']") return null;
      steps.push({ key });
      at = i + 2;
    } else if (path[at] === '[') {
      const match = /^\[(\d+)\]/.exec(path.slice(at));
      if (!match) return null;
      steps.push({ position: Number(match[1]) });
      at += match[0].length;
    } else return null;
  }
  return steps;
}

/** The node a path names in this model, or -1. The inverse of pathOf. */
export function resolvePath(model: TreeModel, path: string): number {
  if (model.format === 'xml') {
    const steps = splitXmlPath(path);
    if (steps === null) return -1;
    let node = 0;
    for (const step of steps) {
      node = findXmlStep(model, node, step);
      if (node < 0) return -1;
    }
    return node;
  }
  const steps = splitJsonPath(path);
  if (steps === null) return -1;
  // `$` is the document's one value.
  let node = model.firstChild[0]!;
  if (node < 0) return -1;
  for (const step of steps) {
    if ('position' in step) {
      if (model.kind[node] !== NodeKind.Array) return -1;
      node = childAt(model, node, step.position);
    } else {
      if (model.kind[node] !== NodeKind.Object) return -1;
      let child = model.firstChild[node]!;
      while (child >= 0 && nameOf(model, child) !== step.key) child = model.nextSibling[child]!;
      node = child;
    }
    if (node < 0) return -1;
  }
  return node;
}
