import DOMPurify from 'dompurify';
import rehypeKatex from 'rehype-katex';
import rehypeStringify from 'rehype-stringify';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import faviconSvg from '../../../../docs/brand/boafodesk-logo-small.svg?raw';
import { baseCss, embeddedKatexCss } from './style';

/** The app's small logo, as the exported page's tab icon. The page's CSP allows data: images. */
export const EXPORT_FAVICON = `data:image/svg+xml;base64,${btoa(faviconSvg)}`;

/** Blocks everything but inline styles and data: images and fonts. */
export const EXPORT_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";

/** Turns diagram source into SVG markup. Injectable so tests need no layout engine. */
export type MermaidRenderer = (source: string, id: string) => Promise<string>;

/**
 * Runs a task that must not overlap other users of the shared diagram engine.
 * The live preview passes its own queue so an export and a preview never
 * render at the same time.
 */
export type ExclusiveRunner = <T>(task: () => Promise<T>) => Promise<T>;

export interface HtmlOptions {
  title: string;
  /** CSS of a user theme, added after the built-in style. Pass it through sanitizeThemeCss first. */
  themeCss?: string;
  renderMermaid?: MermaidRenderer;
  /** Wraps each diagram render of the built-in renderer. Defaults to running the task directly. */
  exclusive?: ExclusiveRunner;
}

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
}

/** Differs from the live preview's prefix: mermaid.render removes elements that carry its id. */
export const EXPORT_MERMAID_ID_PREFIX = 'kd-export-mermaid-';

/**
 * Set on every export render, because the diagram engine is shared with the
 * live preview. The secure list also covers the keys that could inject CSS.
 */
export const EXPORT_MERMAID_CONFIG = {
  startOnLoad: false,
  securityLevel: 'strict',
  theme: 'default',
  htmlLabels: false,
  flowchart: { htmlLabels: false },
  fontFamily: 'sans-serif',
  secure: [
    'secure',
    'securityLevel',
    'startOnLoad',
    'maxTextSize',
    'suppressErrorRendering',
    'maxEdges',
    'themeCSS',
    'themeVariables',
    'fontFamily',
  ],
} as const;

let mermaidCounter = 0;

const runDirectly: ExclusiveRunner = (task) => task();

export async function renderMermaidSvg(
  source: string,
  id: string,
  exclusive: ExclusiveRunner = runDirectly,
): Promise<string> {
  const { default: mermaid } = await import('mermaid');
  return exclusive(async () => {
    mermaid.initialize({
      ...EXPORT_MERMAID_CONFIG,
      flowchart: { ...EXPORT_MERMAID_CONFIG.flowchart },
      secure: [...EXPORT_MERMAID_CONFIG.secure],
    });
    const { svg } = await mermaid.render(id, source);
    return svg;
  });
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
      const svg = await render(textOf(code), `${EXPORT_MERMAID_ID_PREFIX}${mermaidCounter}`);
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

const CSS_COMMENT = /\/\*[\s\S]*?\*\//g;
const CSS_ESCAPE = /\\(?:([0-9a-fA-F]{1,6})[ \t\n\r\f]?|(\r\n|[\s\S]))/g;
/** Anything that can fetch a resource, except a url() with a data: target. */
const CSS_FETCH =
  /@import|image-set|cross-fade|\bsrc\s*\(|\belement\s*\(|url\s*\((?!\s*['"]?data:)/i;

/** Resolves CSS escapes the way a browser does, so a hidden keyword can be seen. */
function decodeCssEscapes(css: string): string {
  return css.replace(CSS_ESCAPE, (_all, hex: string | undefined, other: string | undefined) => {
    if (hex === undefined) return other === '\n' || other === '\r\n' ? '' : (other ?? '');
    const code = Number.parseInt(hex, 16);
    return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
      ? '\ufffd'
      : String.fromCodePoint(code);
  });
}

/**
 * Drops @import rules and every url() that is not a data: URL, so a theme
 * cannot load anything. A sheet that still reaches a fetching construct once
 * its escapes are decoded (for example "\75 rl(") is dropped whole.
 */
export function sanitizeThemeCss(css: string): string {
  const cleaned = css
    .replace(CSS_COMMENT, '')
    .replace(/@import\s+[^;]*;?/gi, '')
    .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (match, _quote: string, target: string) =>
      /^data:/i.test(target.trim()) ? match : 'none',
    );
  return CSS_FETCH.test(decodeCssEscapes(cleaned)) ? '' : cleaned;
}

/** Escapes every "<" so theme CSS can never close its style element. */
export function escapeCssForStyleElement(css: string): string {
  return css.replace(/</g, '\\3c ');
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
  const { exclusive } = options;
  const render: MermaidRenderer =
    options.renderMermaid ?? ((source, id) => renderMermaidSvg(source, id, exclusive));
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
    ? `<style>${escapeCssForStyleElement(options.themeCss)}</style>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${EXPORT_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(options.title)}</title>
<link rel="icon" type="image/svg+xml" href="${EXPORT_FAVICON}">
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
