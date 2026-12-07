/*
 * Helpers for the M0 round-trip spike. They decide whether a change that the
 * editor made to a Markdown file changes what the file means. Two texts mean
 * the same when their syntax trees match after the normalizations listed in
 * `normalizeTree`. The rules are described in docs/spikes/milkdown.md.
 */

export interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  [key: string]: unknown;
}

export type Outcome = 'identical' | 'normalized' | 'damaged';

export interface Difference {
  /** Damage class, such as "code or math changed" or "structure changed". */
  kind: string;
  /** Where in the tree the first difference is, e.g. "root > list[2] > listItem[0]". */
  path: string;
  before: string;
  after: string;
}

const KEPT_KEYS: Record<string, readonly string[]> = {
  heading: ['depth'],
  code: ['lang', 'meta', 'value'],
  math: ['value'],
  inlineMath: ['value'],
  inlineCode: ['value'],
  html: ['value'],
  text: ['value'],
  link: ['url', 'title'],
  image: ['url', 'title', 'alt'],
  list: ['ordered', 'start', 'loose'],
  listItem: ['checked'],
  table: ['align'],
  footnoteReference: ['identifier'],
  footnoteDefinition: ['identifier'],
};

function normalizeLabel(label: unknown): string {
  return String(label ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function collectDefinitions(node: MdNode, out: Map<string, MdNode>): void {
  if (node.type === 'definition') {
    const id = normalizeLabel(node['identifier']);
    if (!out.has(id)) out.set(id, node);
  }
  for (const child of node.children ?? []) collectDefinitions(child, out);
}

/**
 * Turns a syntax tree into the parts that decide its meaning:
 * - positions and parser data are dropped;
 * - reference links and images become inline ones, and definitions go;
 * - CRLF line endings inside values become LF;
 * - a list keeps one "loose" flag, the way it renders, instead of a flag per item;
 * - adjacent text nodes merge.
 */
export function normalizeTree(root: MdNode): MdNode {
  const definitions = new Map<string, MdNode>();
  collectDefinitions(root, definitions);

  const visit = (node: MdNode): MdNode | null => {
    if (node.type === 'definition') return null;
    let type = node.type;
    const out: MdNode = { type };
    if (type === 'linkReference' || type === 'imageReference') {
      const def = definitions.get(normalizeLabel(node['identifier']));
      type = type === 'linkReference' ? 'link' : 'image';
      out.type = type;
      out['url'] = def?.['url'] ?? null;
      out['title'] = def?.['title'] ?? null;
      if (type === 'image') out['alt'] = node['alt'] ?? null;
    }
    if (type === 'list') {
      const items = node.children ?? [];
      out['loose'] = Boolean(node['spread']) || items.some((item) => Boolean(item['spread']));
    }
    for (const key of KEPT_KEYS[type] ?? []) {
      if (key in out) continue;
      const value = node[key];
      out[key] = typeof value === 'string' ? value.replace(/\r\n?/g, '\n') : (value ?? null);
    }
    if (node.children) {
      const children: MdNode[] = [];
      for (const child of node.children) {
        const next = visit(child);
        if (!next) continue;
        const last = children[children.length - 1];
        if (next.type === 'text' && last && last.type === 'text') {
          last['value'] = String(last['value']) + String(next['value']);
        } else {
          children.push(next);
        }
      }
      out.children = children;
    }
    return out;
  };

  return visit(root) ?? { type: 'root', children: [] };
}

const CODE_LIKE = new Set(['code', 'math', 'inlineMath', 'inlineCode']);

function preview(node: MdNode | undefined): string {
  if (!node) return '(nothing)';
  const text = JSON.stringify(node);
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

function textOf(node: MdNode): string {
  if (typeof node.value === 'string') return node.value;
  return (node.children ?? []).map(textOf).join('');
}

/** Finds the first place where two normalized trees differ, or null when they match. */
export function firstDifference(a: MdNode, b: MdNode, path = 'root'): Difference | null {
  if (a.type !== b.type) {
    const lost = textOf(a).length > textOf(b).length;
    return {
      kind: lost ? 'content lost' : 'structure changed',
      path,
      before: preview(a),
      after: preview(b),
    };
  }
  for (const key of Object.keys(a)) {
    if (key === 'children' || key === 'type') continue;
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
      let kind = 'attribute changed';
      if (CODE_LIKE.has(a.type)) kind = 'code or math changed';
      else if (a.type === 'text') kind = 'text changed';
      else if (a.type === 'html') kind = 'html changed';
      return { kind, path: `${path}.${key}`, before: preview(a), after: preview(b) };
    }
  }
  const ac = a.children ?? [];
  const bc = b.children ?? [];
  const shared = Math.min(ac.length, bc.length);
  for (let i = 0; i < shared; i++) {
    const left = ac[i];
    const right = bc[i];
    if (!left || !right) continue;
    const diff = firstDifference(left, right, `${path} > ${left.type}[${i}]`);
    if (diff) return diff;
  }
  if (ac.length !== bc.length) {
    return {
      kind: ac.length > bc.length ? 'content lost' : 'content added',
      path,
      before: preview(ac[shared]),
      after: preview(bc[shared]),
    };
  }
  return null;
}

/** The first line that differs between two texts, for examples in the report. */
export function firstChangedLine(
  before: string,
  after: string,
): { line: number; before: string; after: string } | null {
  if (before === after) return null;
  const a = before.split('\n');
  const b = after.split('\n');
  const count = Math.max(a.length, b.length);
  for (let i = 0; i < count; i++) {
    if (a[i] !== b[i]) return { line: i + 1, before: a[i] ?? '(end)', after: b[i] ?? '(end)' };
  }
  return { line: count, before: '(same lines)', after: '(same lines)' };
}

/** Names the kind of a meaning-preserving change from the first line that changed. */
export function normalizationKind(before: string, after: string): string {
  if (before.includes('\r\n') && !after.includes('\r\n')) return 'line endings';
  const line = firstChangedLine(before, after);
  if (!line) return 'none';
  const a = line.before.trim();
  const b = line.after.trim();
  if (a === b) return 'whitespace';
  if (a.replace(/\s+/g, '') === b.replace(/\s+/g, '')) return 'spacing or padding';
  if (a === '' || b === '') return 'blank lines';
  if (/^[-*+]\s/.test(a) && /^[-*+]\s/.test(b)) return 'list marker';
  if (/^\d+[.)]/.test(a) && /^\d+[.)]/.test(b)) return 'list numbering';
  if (/^[-*_ ]{3,}$/.test(a) && /^[-*_ ]{3,}$/.test(b)) return 'thematic break style';
  if (/^[=-]+$/.test(b) || /^[=-]+$/.test(a) || a.startsWith('#') !== b.startsWith('#'))
    return 'heading style';
  if (a.replace(/[*_]/g, '') === b.replace(/[*_]/g, '')) return 'emphasis marker';
  if (a.replace(/\\/g, '') === b.replace(/\\/g, '')) return 'escaping';
  if (/\]\[|\]:/.test(a) || /\]\[|\]:/.test(b)) return 'reference links';
  if (/^(```|~~~)/.test(a) || /^(```|~~~)/.test(b)) return 'code fence style';
  if (/<https?:|<[^>]+@/.test(a)) return 'autolink style';
  return 'other';
}
