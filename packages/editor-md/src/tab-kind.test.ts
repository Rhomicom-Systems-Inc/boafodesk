import {
  unavailableWorkbenchServices,
  type RendererRegistry,
  type TabContext,
  type TabKind,
} from '@kentedesk/contracts';
import { describe, expect, it } from 'vitest';
import { rendererModule } from './renderer';
import { getLiveEditor, markdownTabKind, setBufferText } from './tab-kind';

function context(titles: string[] = []): TabContext {
  return {
    tabId: 't1',
    setTitle: (title) => titles.push(title),
    setDirty: () => {},
    symbolsChanged: () => {},
    stateChanged: () => {},
    services: unavailableWorkbenchServices(),
    t: (key) => key,
  };
}

async function waitFor(check: () => boolean): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > 5000) throw new Error('Timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('markdownTabKind', () => {
  it('creates state with a buffer id', () => {
    const state = markdownTabKind.create({ path: '/notes/a.md' });
    expect(state.path).toBe('/notes/a.md');
    expect(state.bufferId).not.toBe('');
  });

  it('rejects saved state without a buffer id', () => {
    expect(() => markdownTabKind.restore({ path: 'a.md' })).toThrow();
    expect(markdownTabKind.restore({ bufferId: 'b1', scrollTop: 4 })).toEqual({
      bufferId: 'b1',
      scrollTop: 4,
    });
  });

  it('renders the buffer into the host and disposes cleanly', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const state = markdownTabKind.create({ path: 'C:\\docs\\b.md' });
    setBufferText(state.bufferId, '# Hello\n\n- one\n');
    const titles: string[] = [];
    const instance = markdownTabKind.render(host, state, context(titles));
    await waitFor(() => getLiveEditor(state.bufferId) !== undefined);

    expect(titles).toEqual(['b.md']);
    expect(host.querySelector('h1')?.textContent).toBe('Hello');
    expect(getLiveEditor(state.bufferId)?.getMarkdown()).toBe('# Hello\n\n- one\n');
    expect(instance.serialize()).toMatchObject({
      bufferId: state.bufferId,
      path: 'C:\\docs\\b.md',
    });

    instance.dispose();
    expect(getLiveEditor(state.bufferId)).toBeUndefined();
    await waitFor(() => host.childElementCount === 0);
  });

  it('is registered by the renderer module', () => {
    const kinds: TabKind<unknown>[] = [];
    const registry: RendererRegistry = {
      registerTabKind: (kind) => kinds.push(kind as TabKind<unknown>),
      registerCommand: () => {},
      registerSetting: () => {},
      registerTranslations: () => {},
      registerFileHandler: () => {},
      registerSidebarView: () => {},
    };
    rendererModule.register(registry);
    expect(kinds.map((k) => k.id)).toEqual(['markdown']);
  });
});
