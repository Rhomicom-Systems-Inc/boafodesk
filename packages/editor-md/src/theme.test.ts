import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unavailableWorkbenchServices } from '@boafodesk/contracts';
import { describe, expect, it } from 'vitest';
import { MemoryApi } from './memory-api';
import { themeSetting } from './settings';
import { useMarkdownTheme } from './theme';

/** A theme:read answer the test releases by hand. */
function slowThemes(api: MemoryApi) {
  const pending = new Map<string, (css: string) => void>();
  api.handle(
    'theme:read',
    ({ id }) =>
      new Promise<{ css: string }>((resolve) => pending.set(id, (css) => resolve({ css }))),
  );
  return pending;
}

function setup(initial: string) {
  const api = new MemoryApi();
  const pending = slowThemes(api);
  const listeners: Array<(value: unknown) => void> = [];
  const services = unavailableWorkbenchServices({
    settings: {
      get: <T>(key: string) => (key === themeSetting.key ? initial : undefined) as T,
      set: () => Promise.resolve(),
      onChange: (_key, listener) => {
        listeners.push(listener);
        return () => {};
      },
    },
  });
  const change = (value: string) => {
    for (const listener of listeners) listener(value);
  };
  return { api, pending, services, change };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const style = () => document.getElementById('kd-markdown-user-theme');

describe('useMarkdownTheme', () => {
  it('keeps the newest choice when an older read answers late', async () => {
    const { api, pending, services, change } = setup('old');
    const release = useMarkdownTheme(document, services, api, () => {});
    change('new');
    await flush();
    pending.get('new')!('p { color: green }');
    await flush();
    pending.get('old')!('p { color: red }');
    await flush();
    expect(style()?.textContent).toContain('green');
    expect(style()?.textContent).not.toContain('red');
    release();
    expect(style()).toBeNull();
  });

  it('adds nothing when the last tab closed before the read answered', async () => {
    const { api, pending, services } = setup('late');
    const release = useMarkdownTheme(document, services, api, () => {});
    release();
    await flush();
    pending.get('late')!('p { color: blue }');
    await flush();
    expect(style()).toBeNull();
  });
});

describe('markdown focus border styles', () => {
  it('outlines .kd-md-scroller around live mode instead of the inner .ProseMirror column', () => {
    const cssPath = join(dirname(fileURLToPath(import.meta.url)), 'styles', 'markdown.css');
    const css = readFileSync(cssPath, 'utf8');
    expect(css).toContain('.kd-markdown .kd-md-scroller:has(.ProseMirror:focus-visible)');
    expect(css).not.toContain('.kd-markdown .ProseMirror:focus-visible');
  });
});
