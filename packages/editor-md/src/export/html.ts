import DOMPurify from 'dompurify';
import rehypeKatex from 'rehype-katex';
import rehypeStringify from 'rehype-stringify';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { baseCss, embeddedKatexCss } from './style';

/** Blocks everything but inline styles and data: images and fonts. */
export const EXPORT_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";

/** Turns diagram source into SVG markup. Injectable so tests need no layout engine. */
export type MermaidRenderer = (source: string, id: string) => Promise<string>;

export interface HtmlOptions {
  title: string;
  /** CSS of a user theme, added after the built-in style. Pass it through sanitizeThemeCss first. */
  themeCss?: string;
  renderMermaid?: MermaidRenderer;
}

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
}

let mermaidCounter = 0;

export async function renderMermaidSvg(source: string, id: string): Promise<string> {
  const { default: mermaid } = await import('mermaid');
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
  });
  const { svg } = await mermaid.render(id, source);
  return svg;
}

function isMermaidBlock(node: HastNode): HastNode | null {
  if (node.type !== 'element' || node.tagName !== 'pre') return null;
  const code = node.children?.find((child) => child.type === 'element');
  if (!code || code.tagName !== 'code') return null;
  const classes = code.properties?.className;
  if (!Array.isArray(classes) || !classes.includes('language-mermaid')) return null;
  return code;
}

function textOf(node: HastNode): string {
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(textOf).join('');
}

interface DiagramSlots {
  nonce: string;
  svgs: Map<string, string>;
}

async function replaceMermaid(
  node: HastNode,
  render: MermaidRenderer,
  slots: DiagramSlots,
): Promise<void> {
  const children = node.children;
  if (!children) return;
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    if (!child) continue;
    const code = isMermaidBlock(child);
    if (!code) {
      await replaceMermaid(child, render, slots);
      continue;
    }
    try {
      mermaidCounter += 1;
      const svg = await render(textOf(code), `kd-mermaid-${mermaidCounter}`);
      const marker = diagramMarker(slots.nonce, slots.svgs.size);
      slots.svgs.set(marker, svg);
      children[index] = { type: 'raw', value: marker };
    } catch {
      // A diagram that fails to render stays as its source code block.
    }
  }
}

function diagramMarker(nonce: string, index: number): string {
  return `<div class="mermaid-diagram" data-kd-diagram="${nonce}-${index}"></div>`;
}

function mermaidPlugin(render: MermaidRenderer, slots: DiagramSlots) {
  return () => async (tree: HastNode) => {
    await replaceMermaid(tree, render, slots);
  };
}

/** Diagram SVG may carry its own style element, so it is cleaned apart from the page body. */
function sanitizeSvg(svg: string): string {
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ['style'],
    FORBID_TAGS: ['script', 'foreignObject'],
  });
}

/** Removes active content. KaTeX markup and SVG pass through. */
export function sanitizeBody(html: string): string {
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: [
      'script',
      'style',
      'iframe',
      'frame',
      'object',
      'embed',
      'form',
      'link',
      'meta',
      'base',
      'foreignObject',
    ],
    FORBID_ATTR: ['formaction', 'srcdoc'],
  });
}

/** Drops @import rules and every url() that is not a data: URL, so a theme cannot load anything. */
export function sanitizeThemeCss(css: string): string {
  return css
    .replace(/@import\s+[^;]*;?/gi, '')
    .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (match, _quote: string, target: string) =>
      /^data:/i.test(target.trim()) ? match : 'none',
    );
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** A complete, self-contained HTML document. */
export async function markdownToHtml(markdown: string, options: HtmlOptions): Promise<string> {
  const render = options.renderMermaid ?? renderMermaidSvg;
  const slots: DiagramSlots = { nonce: crypto.randomUUID(), svgs: new Map() };
  const file = await unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMath)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeKatex)
    .use(mermaidPlugin(render, slots))
    .use(rehypeStringify, { allowDangerousHtml: true })
    .process(markdown);
  let body = sanitizeBody(String(file));
  for (const [marker, svg] of slots.svgs) {
    const filled = `<div class="mermaid-diagram">${sanitizeSvg(svg)}</div>`;
    body = body.replace(marker, () => filled);
  }
  const theme = options.themeCss
    ? `<style>${options.themeCss.replace(/<\/style/gi, '')}</style>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${EXPORT_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(options.title)}</title>
<style>${embeddedKatexCss()}</style>
<style>${baseCss}</style>
${theme}
</head>
<body>
<article class="markdown-body">
${body}
</article>
</body>
</html>
`;
}
