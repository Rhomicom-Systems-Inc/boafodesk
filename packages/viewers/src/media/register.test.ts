import { describe, expect, it } from 'vitest';
import {
  IMAGE_KIND_ID,
  IMAGE_VIEW_EXTENSIONS,
  IMAGE_VIEW_MAX_BYTES,
  PDF_KIND_ID,
  PDF_VIEW_MAX_BYTES,
  type FileHandler,
  type RendererRegistry,
  type TabKind,
  type TranslationResources,
} from '@boafodesk/contracts';
import { registerMediaViewers } from './register';

function collect() {
  const kinds: TabKind<unknown>[] = [];
  const handlers: FileHandler[] = [];
  const translations: { namespace: string; language: string; resources: TranslationResources }[] =
    [];
  const registry = {
    registerTabKind: (kind: TabKind<unknown>) => kinds.push(kind),
    registerFileHandler: (handler: FileHandler) => handlers.push(handler),
    registerTranslations: (namespace: string, language: string, resources: TranslationResources) =>
      translations.push({ namespace, language, resources }),
  } as unknown as RendererRegistry;
  registerMediaViewers(registry);
  return { kinds, handlers, translations };
}

describe('registerMediaViewers', () => {
  it('registers the image and PDF tab kinds', () => {
    const { kinds } = collect();
    expect(kinds.map((kind) => kind.id).sort()).toEqual([IMAGE_KIND_ID, PDF_KIND_ID].sort());
    expect(kinds.every((kind) => kind.titleKey.startsWith('viewers:'))).toBe(true);
  });

  it('registers strings for every title under the viewers namespace', () => {
    const { translations, kinds } = collect();
    expect(translations).toHaveLength(1);
    expect(translations[0]).toMatchObject({ namespace: 'viewers', language: 'en' });
    for (const kind of kinds) {
      expect(translations[0]?.resources[kind.titleKey.slice('viewers:'.length)]).toBeTruthy();
    }
  });

  it('registers the raster images, svg as a last resort, and pdf, each final when too large', () => {
    const { handlers } = collect();
    const raster = handlers.find(
      (handler) => handler.kindId === IMAGE_KIND_ID && handler.priority === 10,
    );
    const svg = handlers.find(
      (handler) => handler.kindId === IMAGE_KIND_ID && handler.priority === -10,
    );
    const pdf = handlers.find((handler) => handler.kindId === PDF_KIND_ID);
    expect(raster).toMatchObject({
      extensions: IMAGE_VIEW_EXTENSIONS,
      maxBytes: IMAGE_VIEW_MAX_BYTES,
    });
    expect(svg?.extensions).toEqual(['svg']);
    expect(pdf).toMatchObject({ extensions: ['pdf'], priority: 10, maxBytes: PDF_VIEW_MAX_BYTES });
    for (const handler of [raster, svg, pdf]) expect(handler?.finalWhenTooLarge).toBe(true);
  });

  it('builds the init state and reads the path back from a saved state', () => {
    const { handlers } = collect();
    const pdf = handlers.find((handler) => handler.kindId === PDF_KIND_ID)!;
    expect(pdf.createInit('/a/b.pdf')).toEqual({ path: '/a/b.pdf' });
    expect(pdf.pathOf({ path: '/a/b.pdf', page: 3 })).toBe('/a/b.pdf');
    expect(pdf.pathOf({ nope: true })).toBeNull();
    expect(pdf.pathOf(null)).toBeNull();
  });
});
