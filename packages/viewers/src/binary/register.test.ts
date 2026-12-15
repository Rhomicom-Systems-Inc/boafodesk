import { describe, expect, it } from 'vitest';
import {
  BINARY_KIND_ID,
  type FileHandler,
  type RendererRegistry,
  type TabKind,
  type TranslationResources,
} from '@boafodesk/contracts';
import { registerBinaryView } from './register';

describe('registerBinaryView', () => {
  it('registers the binary tab kind, its strings and a handler for any file at the lowest rank', () => {
    const kinds: TabKind<unknown>[] = [];
    const handlers: FileHandler[] = [];
    const translations: { namespace: string; resources: TranslationResources }[] = [];
    registerBinaryView({
      registerTabKind: (kind: TabKind<unknown>) => kinds.push(kind),
      registerFileHandler: (handler: FileHandler) => handlers.push(handler),
      registerTranslations: (
        namespace: string,
        _language: string,
        resources: TranslationResources,
      ) => translations.push({ namespace, resources }),
    } as unknown as RendererRegistry);
    expect(kinds.map((kind) => kind.id)).toEqual([BINARY_KIND_ID]);
    expect(translations[0]?.namespace).toBe('viewers');
    expect(translations[0]?.resources[kinds[0]!.titleKey.slice('viewers:'.length)]).toBe('Binary');
    expect(handlers).toHaveLength(1);
    const handler = handlers[0]!;
    expect(handler).toMatchObject({ kindId: BINARY_KIND_ID, extensions: '*', priority: -100 });
    expect(handler.maxBytes).toBeUndefined();
    expect(handler.finalWhenTooLarge).toBeUndefined();
    expect(handler.readsText).toBeUndefined();
    expect(handler.createInit('/a/b.bin')).toEqual({ path: '/a/b.bin' });
    expect(handler.pathOf({ path: '/a/b.bin', offset: 16 })).toBe('/a/b.bin');
    expect(handler.pathOf({ nope: 1 })).toBeNull();
  });
});
