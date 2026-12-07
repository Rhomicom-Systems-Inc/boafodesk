import type { Ctx, MilkdownPlugin } from '@milkdown/kit/ctx';
import { imageSchema, linkSchema } from '@milkdown/kit/preset/commonmark';
import { $remark } from '@milkdown/kit/utils';

/*
 * Reference links (`[text][id]`, `[text][]`, `[text]`) and reference
 * images stay references when the block they are in is edited. The
 * stock parser turns every reference into an inline link and drops the
 * definition's tie to it, so an edited paragraph came back as
 * `[text](url)` with the definition left unused.
 *
 * Here a tree transform that runs while parsing, before the preset's
 * remark plugins, turns each reference that has a definition into a
 * link or image that remembers its label and form. The link mark and the
 * image node keep those in attributes and write a reference back as long
 * as the target did not change. Definitions are left in the tree, so the
 * preset still records their text and keeps it in the file.
 */

interface Point {
  offset?: number;
}

export interface MdNode {
  type: string;
  children?: MdNode[];
  url?: string;
  title?: string | null;
  identifier?: string;
  label?: string | null;
  referenceType?: string;
  alt?: string | null;
  position?: { start: Point; end: Point };
  [key: string]: unknown;
}

interface Definition {
  url: string;
  title: string | null;
}

function collectDefinitions(node: MdNode, into: Map<string, Definition>): void {
  if (node.type === 'definition' && node.identifier && !into.has(node.identifier)) {
    into.set(node.identifier, { url: node.url ?? '', title: node.title ?? null });
  }
  for (const child of node.children ?? []) collectDefinitions(child, into);
}

function replaceReferences(node: MdNode, definitions: Map<string, Definition>): void {
  const children = node.children;
  if (!children) return;
  children.forEach((child, index) => {
    const isLink = child.type === 'linkReference';
    if ((isLink || child.type === 'imageReference') && child.identifier) {
      const definition = definitions.get(child.identifier);
      if (definition) {
        const reference = {
          url: definition.url,
          title: definition.title,
          referenceLabel: child.label ?? child.identifier,
          referenceType: child.referenceType ?? 'full',
          ...(child.position ? { position: child.position } : {}),
        };
        children[index] = isLink
          ? { type: 'link', children: child.children ?? [], ...reference }
          : { type: 'image', alt: child.alt ?? null, ...reference };
      }
    }
    replaceReferences(children[index] ?? child, definitions);
  });
}

/** Runs inside the Markdown parser, so it sees references before any remark plugin does. */
export function keepReferenceForm(tree: MdNode): MdNode {
  const definitions = new Map<string, Definition>();
  collectDefinitions(tree, definitions);
  if (definitions.size > 0) replaceReferences(tree, definitions);
  return tree;
}

function definitionTexts(node: MdNode, source: string, into: Map<string, string>): void {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (node.type === 'definition' && node.identifier && start !== undefined && end !== undefined) {
    if (!into.has(node.identifier)) into.set(node.identifier, source.slice(start, end));
  }
  for (const child of node.children ?? []) definitionTexts(child, source, into);
}

/**
 * Puts back definitions the output lost. When every block was edited the
 * editor writes the whole file from its nodes, and definitions have no
 * node, so they would vanish. Missing ones go to the end of the file.
 */
export function restoreDefinitions(
  source: string,
  output: string,
  parse: (markdown: string) => MdNode,
): string {
  if (!source.includes(']:')) return output;
  const before = new Map<string, string>();
  definitionTexts(parse(source), source, before);
  if (before.size === 0) return output;
  const after = new Map<string, string>();
  definitionTexts(parse(output), output, after);
  const missing = [...before].filter(([id]) => !after.has(id)).map(([, text]) => text);
  if (missing.length === 0) return output;
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const body = output.replace(/\s+$/, '');
  return (body === '' ? '' : body + eol + eol) + missing.join(eol) + eol;
}

/** The label matching rule of CommonMark: case-insensitive, runs of whitespace as one space. */
export function normalizeLabel(label: string): string {
  return label
    .replace(/[\t\n\r ]+/g, ' ')
    .trim()
    .toLowerCase()
    .toUpperCase();
}

interface ToMarkdownState {
  containerPhrasing(node: MdNode, info: { before: string; after: string }): string;
}

interface ToMarkdownInfo {
  before: string;
  after: string;
}

/**
 * Writes a link reference. A collapsed or shortcut reference whose text
 * no longer matches its label (the user edited the text) becomes a full
 * reference, so it still points at the same definition.
 */
function linkReferenceHandler(
  node: MdNode,
  _parent: unknown,
  state: ToMarkdownState,
  info: ToMarkdownInfo,
): string {
  const text = state.containerPhrasing(node, { before: '[', after: ']' });
  const label = node.label ?? node.identifier ?? '';
  const sameText = normalizeLabel(text) === normalizeLabel(label);
  if (sameText && node.referenceType === 'collapsed') return `[${text}][]`;
  if (sameText && node.referenceType === 'shortcut') {
    // A following `(` or `[` would turn a shortcut into something else.
    return /^[([]/.test(info.after) ? `[${text}][]` : `[${text}]`;
  }
  return `[${text}][${label}]`;
}

function addTo(data: Record<string, unknown>, key: string, value: unknown): void {
  const list = data[key];
  if (Array.isArray(list)) list.push(value);
  else data[key] = [value];
}

function remarkReferenceForm(this: { data(): object }): void {
  const data = this.data() as Record<string, unknown>;
  addTo(data, 'fromMarkdownExtensions', { transforms: [keepReferenceForm] });
  addTo(data, 'toMarkdownExtensions', { handlers: { linkReference: linkReferenceHandler } });
}

export const remarkReferenceFormPlugin = $remark(
  'kentedeskReferenceForm',
  () => remarkReferenceForm,
);

const referenceAttrs = {
  referenceLabel: { default: null, validate: 'string|null' },
  referenceType: { default: null, validate: 'string|null' },
  referenceUrl: { default: null, validate: 'string|null' },
};

function referenceOf(node: Record<string, unknown>): Record<string, string | null> {
  const label = typeof node['referenceLabel'] === 'string' ? node['referenceLabel'] : null;
  return {
    referenceLabel: label,
    referenceType:
      label && typeof node['referenceType'] === 'string' ? node['referenceType'] : null,
    referenceUrl: label && typeof node['url'] === 'string' ? node['url'] : null,
  };
}

/** Adds the reference attributes to the link mark and the image node. */
export function keepReferenceLinks(ctx: Ctx): void {
  ctx.update(linkSchema.key, (prev) => (innerCtx) => {
    const base = prev(innerCtx);
    return {
      ...base,
      attrs: { ...base.attrs, ...referenceAttrs },
      parseMarkdown: {
        match: (node) => node.type === 'link',
        runner: (state, node, markType) => {
          state.openMark(markType, {
            href: node['url'] as string,
            title: (node['title'] as string | null) ?? null,
            ...referenceOf(node),
          });
          state.next(node.children);
          state.closeMark(markType);
        },
      },
      toMarkdown: {
        match: (mark) => mark.type.name === 'link',
        runner: (state, mark) => {
          const { href, title, referenceLabel, referenceType, referenceUrl } = mark.attrs;
          if (typeof referenceLabel === 'string' && referenceUrl === href) {
            state.withMark(mark, 'linkReference', undefined, {
              identifier: normalizeLabel(referenceLabel).toLowerCase(),
              label: referenceLabel,
              referenceType: String(referenceType ?? 'full'),
            });
            return;
          }
          state.withMark(mark, 'link', undefined, { title, url: href });
        },
      },
    };
  });

  ctx.update(imageSchema.key, (prev) => (innerCtx) => {
    const base = prev(innerCtx);
    return {
      ...base,
      attrs: { ...base.attrs, ...referenceAttrs },
      parseMarkdown: {
        match: ({ type }) => type === 'image',
        runner: (state, node, type) => {
          state.addNode(type, {
            src: node['url'] as string,
            alt: (node['alt'] as string | null) ?? '',
            title: (node['title'] as string | null) ?? '',
            ...referenceOf(node),
          });
        },
      },
      toMarkdown: {
        match: (node) => node.type.name === 'image',
        runner: (state, node) => {
          const { src, alt, title, referenceLabel, referenceType, referenceUrl } = node.attrs;
          if (typeof referenceLabel === 'string' && referenceUrl === src) {
            state.addNode('imageReference', undefined, undefined, {
              identifier: normalizeLabel(referenceLabel).toLowerCase(),
              label: referenceLabel,
              referenceType: String(referenceType ?? 'full'),
              alt,
            });
            return;
          }
          state.addNode('image', undefined, undefined, { title, url: src, alt });
        },
      },
    };
  });
}

export const referenceLinks: MilkdownPlugin[] = [remarkReferenceFormPlugin].flat();
