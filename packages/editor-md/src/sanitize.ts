import createDOMPurify, { type Config, type DOMPurify } from 'dompurify';
import { resolveImageSource } from './image-path';
import { sanitizeThemeCss } from './theme-css';

/** How images inside raw HTML are treated. */
export interface HtmlImageOptions {
  documentPath: string | null;
  /** True if remote images may load for this document. */
  remoteAllowed: boolean;
}

/** Attribute that holds a blocked remote image's URL. The editor shows a placeholder for it. */
export const BLOCKED_REMOTE_ATTR = 'data-kd-remote-src';

const CONFIG: Config = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: [
    'style',
    'script',
    'iframe',
    'frame',
    'frameset',
    'object',
    'embed',
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'option',
    'link',
    'meta',
    'base',
    'video',
    'audio',
    'source',
    'track',
    'picture',
    'template',
    'dialog',
  ],
  // Inline styles and these attributes can load remote resources.
  FORBID_ATTR: ['style', 'srcset', 'background', 'poster', 'formaction', 'action', 'ping'],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: true,
  RETURN_DOM_FRAGMENT: true,
};

type FullWindow = Window & typeof globalThis;

const purifiers = new WeakMap<Window, DOMPurify>();
let current: HtmlImageOptions = { documentPath: null, remoteAllowed: false };

function getPurifier(win: FullWindow): DOMPurify {
  const existing = purifiers.get(win);
  if (existing) return existing;
  const created = createDOMPurify(win);
  created.addHook('afterSanitizeAttributes', (node) => {
    if (node.nodeName === 'A' && node instanceof win.HTMLElement) {
      node.setAttribute('rel', 'noopener noreferrer');
      node.removeAttribute('target');
    }
    if (node.nodeName !== 'IMG' || !(node instanceof win.HTMLElement)) return;
    const source = resolveImageSource(node.getAttribute('src') ?? '', current.documentPath);
    switch (source.kind) {
      case 'local':
      case 'data':
        node.setAttribute('src', source.url);
        break;
      case 'remote':
        if (current.remoteAllowed) {
          node.setAttribute('src', source.url);
          node.setAttribute('referrerpolicy', 'no-referrer');
        } else {
          node.removeAttribute('src');
          node.setAttribute(BLOCKED_REMOTE_ATTR, source.url);
        }
        break;
      case 'unavailable':
        node.removeAttribute('src');
        break;
    }
  });
  purifiers.set(win, created);
  return created;
}

/**
 * Cleans raw HTML from a Markdown file: no scripts, event handlers,
 * frames, forms, style elements or inline styles. Image sources are
 * rewritten: local paths to the app's local file URL, remote URLs only
 * when allowed (otherwise kept in BLOCKED_REMOTE_ATTR).
 */
export function sanitizeHtml(
  html: string,
  options: HtmlImageOptions,
  win: Window = window,
): DocumentFragment {
  const instance = getPurifier(win as FullWindow);
  current = options;
  try {
    return instance.sanitize(html, CONFIG) as unknown as DocumentFragment;
  } finally {
    current = { documentPath: null, remoteAllowed: false };
  }
}

const SVG_CONFIG: Config = {
  USE_PROFILES: { svg: true, svgFilters: true },
  // foreignObject would bring HTML back in. Scripts never belong in a diagram.
  FORBID_TAGS: ['foreignObject', 'script'],
  ALLOW_DATA_ATTR: false,
  RETURN_DOM_FRAGMENT: true,
};

/** A `url(` that points somewhere other than a fragment of the same SVG. */
const OUTSIDE_URL = /url\(\s*['"]?\s*(?!#)/i;

const svgPurifiers = new WeakMap<Window, DOMPurify>();

function getSvgPurifier(win: FullWindow): DOMPurify {
  const existing = svgPurifiers.get(win);
  if (existing) return existing;
  const created = createDOMPurify(win);
  created.addHook('uponSanitizeElement', (node, data) => {
    if (data.tagName === 'style') node.textContent = sanitizeThemeCss(node.textContent ?? '');
  });
  created.addHook('afterSanitizeAttributes', (node) => {
    if (!(node instanceof win.Element)) return;
    for (const { name, value } of [...node.attributes]) {
      const lower = name.toLowerCase();
      if (lower === 'style') {
        node.setAttribute(name, sanitizeThemeCss(value));
      } else if ((lower === 'href' || lower === 'xlink:href') && !value.trim().startsWith('#')) {
        node.removeAttribute(name);
      } else if (OUTSIDE_URL.test(value)) {
        node.removeAttribute(name);
      }
    }
  });
  svgPurifiers.set(win, created);
  return created;
}

/**
 * Cleans a diagram's SVG before it goes into the page. Diagram sources
 * come from untrusted Markdown, so nothing in the result may run code or
 * load anything: no scripts or HTML islands, links only to fragments of
 * the same SVG, and style sheets cleaned like a user theme (no imports,
 * no remote URLs).
 */
export function sanitizeSvg(svg: string, win: Window = window): DocumentFragment {
  return getSvgPurifier(win as FullWindow).sanitize(svg, SVG_CONFIG) as unknown as DocumentFragment;
}
