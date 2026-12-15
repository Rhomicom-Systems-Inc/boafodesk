import {
  TREE_JSON_EXTENSIONS,
  TREE_KIND_ID,
  TREE_VIEW_MAX_BYTES,
  TREE_XML_EXTENSIONS,
  type FileHandler,
  type RendererRegistry,
  type TabKind,
  type TranslationResources,
} from '@boafodesk/contracts';
import { describe, expect, it, vi } from 'vitest';
import { registerTreeView, TREE_PRIORITY } from './register';

vi.mock('./tree-client', () => ({ createWorkerJob: () => undefined }));

function collect() {
  const kinds: TabKind<unknown>[] = [];
  const handlers: FileHandler[] = [];
  const translations: { namespace: string; resources: TranslationResources }[] = [];
  const registry = {
    registerTabKind: (kind: TabKind<unknown>) => kinds.push(kind),
    registerFileHandler: (handler: FileHandler) => handlers.push(handler),
    registerTranslations: (namespace: string, _language: string, resources: TranslationResources) =>
      translations.push({ namespace, resources }),
  } as unknown as RendererRegistry;
  registerTreeView(registry);
  return { kinds, handlers, translations };
}

describe('registerTreeView', () => {
  it('registers one tab kind with a translated title', () => {
    const { kinds, translations } = collect();
    expect(kinds.map((kind) => kind.id)).toEqual([TREE_KIND_ID]);
    expect(translations[0]!.namespace).toBe('viewers');
    expect(translations[0]!.resources[kinds[0]!.titleKey.slice('viewers:'.length)]).toBeTruthy();
  });

  it('handles XML and JSON extensions below the code editor and the picture and preview handlers', () => {
    const { handlers } = collect();
    expect(handlers.map((h) => h.extensions)).toEqual([TREE_XML_EXTENSIONS, TREE_JSON_EXTENSIONS]);
    for (const handler of handlers) {
      expect(handler.priority).toBe(TREE_PRIORITY);
      expect(handler.priority).toBeLessThan(-10);
      expect(handler.maxBytes).toBe(TREE_VIEW_MAX_BYTES);
      expect(handler.finalWhenTooLarge).toBeUndefined();
    }
    expect(handlers[0]!.extensions).toContain('svg');
  });

  it('builds a tab init and reads the path back from saved state', () => {
    const [handler] = collect().handlers;
    const init = handler!.createInit('/a/b.xml');
    expect(init).toEqual({ path: '/a/b.xml' });
    expect(handler!.pathOf!({ path: '/a/b.xml', expanded: [] })).toBe('/a/b.xml');
    expect(handler!.pathOf!({ nope: 1 })).toBeNull();
  });
});
