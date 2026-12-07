import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { isLocalReference, localImageDataUrl, type InlineImagesOptions } from './images';

interface MdNode {
  type: string;
  url?: string;
  alt?: string | null;
  identifier?: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: MdNode[];
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

/** A front-matter block at the very start: "---" ... "---" (or "..."). */
const FRONT_MATTER = /^\u{FEFF}?---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u;

/**
 * Pandoc reads keys such as epub-cover-image, css and include files from
 * front matter, so the whole block is dropped before conversion.
 */
export function stripFrontMatter(markdown: string): string {
  return markdown.replace(FRONT_MATTER, '');
}

function escapeText(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/[\\`*_{}[\]()#+\-.!<>|~$&:@^"'=]/g, '\\$&');
}

function escapeAlt(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/[\\[\]]/g, '\\$&');
}

function collect(node: MdNode, visit: (node: MdNode) => void): void {
  visit(node);
  for (const child of node.children ?? []) collect(child, visit);
}

/**
 * Makes Markdown safe to hand to pandoc. Front matter is dropped. Images
 * that pass the access check are embedded as data: URLs, since pandoc runs
 * in its sandbox and cannot read files. Remote, missing and disallowed images
 * become their alt text, so pandoc never fetches or reads anything.
 */
export async function preparePandocMarkdown(
  markdown: string,
  options: InlineImagesOptions,
): Promise<string> {
  const text = stripFrontMatter(markdown);
  const tree = unified().use(remarkParse).use(remarkGfm).use(remarkMath).parse(text) as MdNode;
  const definitions = new Map<string, string>();
  const images: MdNode[] = [];
  collect(tree, (node) => {
    if (node.type === 'definition' && node.identifier !== undefined && node.url !== undefined) {
      definitions.set(node.identifier, node.url);
    } else if (node.type === 'image' || node.type === 'imageReference') {
      images.push(node);
    }
  });

  const edits: Edit[] = [];
  for (const node of images) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    const alt = node.alt ?? '';
    const url = node.type === 'image' ? node.url : definitions.get(node.identifier ?? '');
    const reference = url?.trim() ?? '';
    const dataUrl = isLocalReference(reference)
      ? await localImageDataUrl(reference, options)
      : null;
    edits.push({
      start,
      end,
      text: dataUrl === null ? escapeText(alt) : `![${escapeAlt(alt)}](${dataUrl})`,
    });
  }

  let result = text;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }
  return result;
}
