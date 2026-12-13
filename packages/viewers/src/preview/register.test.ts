import { describe, expect, it } from 'vitest';
import {
  HTML_PREVIEW_KIND_ID,
  type FileHandler,
  type RendererRegistry,
} from '@boafodesk/contracts';
import { registerHtmlPreview } from './register';

describe('registerHtmlPreview', () => {
  it('registers a handler below the code editor that is not final', () => {
    const handlers: FileHandler[] = [];
    const kinds: string[] = [];
    const registry = {
      registerTabKind: (kind: { id: string }) => kinds.push(kind.id),
      registerCommand: () => undefined,
      registerSetting: () => undefined,
      registerTranslations: () => undefined,
      registerFileHandler: (handler: FileHandler) => handlers.push(handler),
      registerSidebarView: () => undefined,
    } as unknown as RendererRegistry;
    registerHtmlPreview(registry);
    expect(kinds).toEqual([HTML_PREVIEW_KIND_ID]);
    const [handler] = handlers;
    expect(handler?.priority).toBeLessThan(0);
    expect(handler?.extensions).toEqual(['html', 'htm']);
    expect(handler?.finalWhenTooLarge).toBeUndefined();
    expect(handler?.createInit('/a.html')).toEqual({ path: '/a.html' });
    expect(handler?.pathOf({ path: '/a.html', allowRemote: false })).toBe('/a.html');
    expect(handler?.pathOf({})).toBeNull();
  });
});
