import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMarkdownEditor, type MarkdownEditor } from '../editor';
import type { LiveFeatures } from './features';
import { highlightCode } from './highlight';
import { renderMath } from './views';

const mermaidInitialize = vi.fn();
const mermaidRender = vi.fn(async (id: string) => ({
  svg: `<svg id="${id}" data-theme="ok"></svg>`,
}));

vi.mock('mermaid', () => ({
  default: { initialize: mermaidInitialize, render: mermaidRender },
}));

const open: MarkdownEditor[] = [];

function features(overrides: Partial<LiveFeatures> = {}): LiveFeatures & { allowed: boolean } {
  const listeners = new Set<() => void>();
  const result: LiveFeatures & { allowed: boolean } = {
    allowed: false,
    documentPath: () => '/docs/n.md',
    remoteImagesAllowed: (): boolean => result.allowed,
    allowRemoteImages: () => {
      result.allowed = true;
      for (const listener of listeners) listener();
    },
    onImageSettingsChange: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    t: (key: string) => key,
    ...overrides,
  };
  return result;
}

async function make(markdown: string, live: LiveFeatures = features()): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.append(host);
  open.push(await createMarkdownEditor(host, markdown, { features: live }));
  return host;
}

afterEach(async () => {
  for (const editor of open.splice(0)) await editor.destroy();
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.style.colorScheme = '';
  mermaidInitialize.mockClear();
  mermaidRender.mockClear();
});

describe('renderMath', () => {
  it('renders TeX and shows errors inline using --kd-md-error', () => {
    const target = document.createElement('span');
    renderMath(target, 'x^2', false);
    expect(target.querySelector('.katex')).not.toBeNull();
    renderMath(target, '\\frac{', false);
    expect(target.textContent).not.toBe('');
    expect(target.innerHTML).toContain('var(--kd-md-error)');
  });

  it('does not let a formula add links', () => {
    const target = document.createElement('span');
    renderMath(target, '\\href{javascript:alert(1)}{x}', false);
    expect(target.querySelector('a')).toBeNull();
  });
});

describe('live views', () => {
  it('renders inline and block math', async () => {
    const host = await make('Inline $a+b$.\n\n$$\nc^2\n$$\n');
    expect(host.querySelector('.kd-math-inline .katex')).not.toBeNull();
    expect(host.querySelector('.kd-math-block .kd-math-rendered .katex')).not.toBeNull();
  });

  it('shows raw HTML sanitized', async () => {
    const host = await make('<div onclick="x()"><b>bold</b><script>bad()</script></div>\n');
    const html = host.querySelector('.kd-html-rendered');
    expect(html?.querySelector('b')?.textContent).toBe('bold');
    expect(host.querySelector('script')).toBeNull();
    expect(host.querySelector('[onclick]')).toBeNull();
  });

  it('blocks remote images until allowed', async () => {
    const live = features();
    const host = await make('![logo](https://x.test/a.png)\n', live);
    const button = host.querySelector<HTMLButtonElement>('.kd-image-allow');
    expect(button?.textContent).toBe('allowRemoteImages');
    expect(host.querySelector('.kd-image img')).toBeNull();
    button?.click();
    expect(host.querySelector('.kd-image img')?.getAttribute('src')).toBe('https://x.test/a.png');
  });

  it('shows local images through the local file URL', async () => {
    const host = await make('![a](img/a.png)\n');
    expect(host.querySelector('.kd-image img')?.getAttribute('src')).toBe(
      'kd-file://local/docs/img/a.png',
    );
  });

  it('asks to save before showing relative images in an untitled document', async () => {
    const host = await make('![a](img/a.png)\n', features({ documentPath: () => null }));
    expect(host.querySelector('.kd-image')?.textContent).toBe('imageNeedsSave');
  });

  it('re-renders Mermaid diagrams when theme attributes change and disconnects on destroy', async () => {
    const host = await make('```mermaid\ngraph TD\n  A-->B\n```\n');
    await vi.waitFor(() => expect(host.querySelector('.kd-mermaid svg')).not.toBeNull());
    expect(mermaidInitialize).toHaveBeenLastCalledWith(expect.objectContaining({ theme: 'dark' }));
    const initialCalls = mermaidRender.mock.calls.length;

    document.documentElement.style.colorScheme = 'light';
    document.documentElement.setAttribute('data-theme', 'classic-light');
    await vi.waitFor(() => expect(mermaidRender.mock.calls.length).toBeGreaterThan(initialCalls));
    expect(mermaidInitialize).toHaveBeenLastCalledWith(
      expect.objectContaining({ theme: 'default' }),
    );

    const afterThemeCalls = mermaidRender.mock.calls.length;
    for (const editor of open.splice(0)) await editor.destroy();
    document.documentElement.style.colorScheme = 'dark';
    document.documentElement.setAttribute('data-theme', 'classic-dark');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mermaidRender.mock.calls.length).toBe(afterThemeCalls);
  });

  it('emits function, tagName, and angleBracket token classes in code highlighting', async () => {
    const jsRanges = highlightCode('foo(1);\n', 'javascript');
    if (jsRanges === null) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const loadedJs = highlightCode('foo(1);\n', 'javascript') ?? [];
    expect(loadedJs.some((r) => r.classes.includes('tok-function'))).toBe(true);

    const htmlRanges = highlightCode('<div>hi</div>\n', 'html');
    if (htmlRanges === null) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const loadedHtml = highlightCode('<div>hi</div>\n', 'html') ?? [];
    expect(loadedHtml.some((r) => r.classes.includes('tok-tagName'))).toBe(true);
    expect(loadedHtml.some((r) => r.classes.includes('tok-angleBracket'))).toBe(true);
  });
});
