import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(async (id: string) => ({ svg: `<svg id="${id}"></svg>` })),
}));
vi.mock('mermaid', () => ({ default: mermaidMock }));

import {
  EXPORT_CSP,
  EXPORT_FAVICON,
  EXPORT_MERMAID_ID_PREFIX,
  markdownToHtml,
  renderMermaidSvg,
  sanitizeThemeCss,
} from './html';
import { embedKatexFonts } from './style';

const stubMermaid = async (source: string): Promise<string> =>
  `<svg xmlns="http://www.w3.org/2000/svg"><style>.a{fill:red}</style><text>${source.trim()}</text></svg>`;

function render(markdown: string, extra: Partial<Parameters<typeof markdownToHtml>[1]> = {}) {
  return markdownToHtml(markdown, { title: 'Doc', renderMermaid: stubMermaid, ...extra });
}

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

describe('markdownToHtml', () => {
  it('renders headings, tables and task lists', async () => {
    const doc = parse(
      await render('# Title\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n- [ ] open\n'),
    );
    expect(doc.querySelector('h1')?.textContent).toBe('Title');
    expect(doc.querySelectorAll('table td')).toHaveLength(2);
    const boxes = doc.querySelectorAll('input[type="checkbox"]');
    expect(boxes).toHaveLength(2);
    expect((boxes[0] as HTMLInputElement).checked).toBe(true);
  });

  it('renders inline and block math as KaTeX markup', async () => {
    const doc = parse(await render('Inline $x^2$ here.\n\n$$\n\\frac{a}{b}\n$$\n'));
    expect(doc.querySelectorAll('.katex').length).toBe(2);
    expect(doc.querySelector('.katex-display')).not.toBeNull();
  });

  it('removes scripts, event handlers, iframes, objects and forms', async () => {
    const html = await render(
      '<script>alert(1)</script>\n\n<img src="x.png" onerror="alert(1)">\n\n<iframe src="https://x.test"></iframe>\n\n<object data="a"></object>\n\n<form action="/x"><button>go</button></form>\n\n<p onclick="x()">text</p>',
    );
    const doc = parse(html);
    const body = doc.querySelector('article')?.innerHTML ?? '';
    expect(body).not.toMatch(/<script|<iframe|<object|<form|onerror|onclick/i);
    expect(body).toContain('text');
  });

  it('replaces mermaid blocks with SVG and keeps the diagram style', async () => {
    const doc = parse(await render('```mermaid\ngraph TD; A-->B\n```\n'));
    expect(doc.querySelector('.mermaid-diagram svg text')?.textContent).toBe('graph TD; A-->B');
    expect(doc.querySelector('.mermaid-diagram svg style')).not.toBeNull();
    expect(doc.querySelector('pre')).toBeNull();
  });

  it('keeps the code block when a diagram fails', async () => {
    const doc = parse(
      await render('```mermaid\nbroken\n```\n', {
        renderMermaid: () => Promise.reject(new Error('bad')),
      }),
    );
    expect(doc.querySelector('pre code')?.textContent).toContain('broken');
  });

  it('adds a strict content security policy', async () => {
    const doc = parse(await render('x'));
    const meta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]');
    expect(meta?.getAttribute('content')).toBe(EXPORT_CSP);
    expect(EXPORT_CSP).toContain("default-src 'none'");
  });

  it('uses the small app logo as an inline tab icon', async () => {
    const doc = parse(await render('x'));
    const icon = doc.querySelector('link[rel="icon"]');
    expect(icon?.getAttribute('href')).toBe(EXPORT_FAVICON);
    expect(EXPORT_FAVICON).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(atob(EXPORT_FAVICON.split(',')[1] ?? '')).toContain('aria-label="Boafodesk"');
  });

  it('never points at remote or file URLs', async () => {
    const html = await render('$x$ ![a](pic.png)');
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
    expect(html).not.toMatch(/file:/);
  });

  it('escapes the title and adds theme CSS', async () => {
    const html = await render('x', { title: 'A <b> & "c"', themeCss: 'h1{color:red}' });
    expect(html).toContain('<title>A &lt;b&gt; &amp; &quot;c&quot;</title>');
    expect(html).toContain('h1{color:red}');
  });
});

describe('diagram ids and configuration', () => {
  beforeEach(() => {
    mermaidMock.initialize.mockClear();
    mermaidMock.render.mockClear();
  });

  it('uses an id prefix that differs from the live preview', async () => {
    const ids: string[] = [];
    await render('```mermaid\nA\n```\n\n```mermaid\nB\n```\n', {
      renderMermaid: async (_source, id) => {
        ids.push(id);
        return '<svg></svg>';
      },
    });
    expect(EXPORT_MERMAID_ID_PREFIX).toBe('kd-export-mermaid-');
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(id.startsWith('kd-export-mermaid-')).toBe(true);
    expect(new Set(ids).size).toBe(2);
  });

  it('sets the full strict configuration on every render', async () => {
    await renderMermaidSvg('graph TD; A-->B', 'kd-export-mermaid-1');
    await renderMermaidSvg('graph TD; A-->C', 'kd-export-mermaid-2');
    expect(mermaidMock.initialize).toHaveBeenCalledTimes(2);
    const config = mermaidMock.initialize.mock.calls[1]?.[0] as Record<string, unknown>;
    expect(config).toMatchObject({
      startOnLoad: false,
      securityLevel: 'strict',
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      theme: 'default',
    });
    expect(config['secure']).toEqual(
      expect.arrayContaining(['securityLevel', 'themeCSS', 'themeVariables', 'fontFamily']),
    );
  });

  it('runs the render inside the exclusive runner when one is given', async () => {
    const events: string[] = [];
    mermaidMock.render.mockImplementationOnce(async (id: string) => {
      events.push('render');
      return { svg: `<svg id="${id}"></svg>` };
    });
    const exclusive = async <T>(task: () => Promise<T>): Promise<T> => {
      events.push('start');
      const value = await task();
      events.push('end');
      return value;
    };
    await markdownToHtml('```mermaid\nA\n```\n', { title: 'Doc', exclusive });
    expect(events).toEqual(['start', 'render', 'end']);
  });
});

describe('theme CSS in the style element', () => {
  it('escapes every "<" so the style element cannot be closed', async () => {
    const html = await render('x', { themeCss: 'a::after{content:"<</style/style><script>"}' });
    const doc = parse(html);
    expect(doc.querySelectorAll('script')).toHaveLength(0);
    const styles = [...doc.querySelectorAll('style')];
    const theme = styles[styles.length - 1]?.textContent ?? '';
    expect(theme).toContain('\\3c \\3c /style/style>');
    expect(theme).not.toContain('<');
    expect(html.match(/<\/style/gi)).toHaveLength(3);
  });
});

describe('sanitizeThemeCss', () => {
  it.each([
    ['an escaped url', 'a{background:\\75 rl(https://x.test/a.png)}'],
    ['an escaped url with a hex letter', 'a{background:\\000075rl(https://x.test/a.png)}'],
    ['a plain backslash escape', 'a{background:u\\rl(https://x.test/a.png)}'],
    ['an escaped import', '\\40 import "https://x.test/a.css";'],
    ['image-set', 'a{background:image-set("https://x.test/a.png" 1x)}'],
    ['an escaped image-set', 'a{background:\\69mage-set("https://x.test/a.png" 1x)}'],
    ['a prefixed image-set', 'a{background:-webkit-image-set("https://x.test/a.png" 1x)}'],
    ['a comment inside import', '@import/**/"https://x.test/a.css";'],
  ])('drops a sheet with %s', (_name, css) => {
    expect(sanitizeThemeCss(css)).toBe('');
  });

  it('neutralizes an upper-case url without dropping the sheet', () => {
    expect(sanitizeThemeCss('a{background:URL(https://x.test/a.png)}')).toBe('a{background:none}');
  });

  it('keeps ordinary rules, data URLs and escapes in strings', () => {
    const css = 'a::before{content:"\\201C"}\nb{background:url(data:image/png;base64,AAA)}';
    expect(sanitizeThemeCss(css)).toBe(css);
  });

  it('drops imports and url values that are not data URLs', () => {
    const css = sanitizeThemeCss(
      '@import url("https://x.test/a.css");\n@import "b.css";\nbody{background:url(https://x.test/a.png)}\nh1{background:url("data:image/png;base64,AAA")}',
    );
    expect(css).not.toContain('@import');
    expect(css).not.toContain('x.test');
    expect(css).toContain('url("data:image/png;base64,AAA")');
  });
});

describe('embedKatexFonts', () => {
  it('turns every KaTeX font source into a data URL', () => {
    const path = createRequire(import.meta.url).resolve('katex/dist/katex.min.css');
    const css = readFileSync(path, 'utf8');
    const names = [...css.matchAll(/url\(fonts\/([^)]+)\.woff2\)/g)].map((m) => m[1] ?? '');
    expect(names.length).toBeGreaterThan(10);
    const fonts = Object.fromEntries(names.map((name) => [name, `data:font/woff2;base64,${name}`]));
    const out = embedKatexFonts(css, fonts);
    const urls = [...out.matchAll(/url\(([^)]*)\)/g)].map((m) => m[1] ?? '');
    expect(urls).toHaveLength(names.length);
    for (const url of urls) expect(url.startsWith('data:font/woff2;base64,')).toBe(true);
    expect(out).not.toMatch(/\.ttf|\.woff\b/);
  });
});
