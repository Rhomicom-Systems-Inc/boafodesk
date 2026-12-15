import { describe, expect, it } from 'vitest';
import { codeStateSchema, createCodeState, restoreCodeState } from './state';
import { codeKind } from './kind';
import { rendererModule } from './renderer';
import type { FileHandler, RendererRegistry } from '@boafodesk/contracts';
import { MAX_OPEN_FILE_BYTES } from '@boafodesk/contracts';

describe('code state', () => {
  it('creates an untitled document with a fresh buffer id', () => {
    const a = createCodeState();
    const b = createCodeState({ path: null });
    expect(a.path).toBeNull();
    expect(a.bufferId).not.toBe(b.bufferId);
    expect(a.encoding).toBe('utf-8');
  });

  it('creates a state for a path and an initial location', () => {
    const state = createCodeState({ path: '/work/a.ts', location: { line: 3, column: 2 } });
    expect(state.path).toBe('/work/a.ts');
    expect(state.location).toEqual({ line: 3, column: 2 });
  });

  it('restores a saved state with selection and scroll', () => {
    const saved = {
      ...createCodeState({ path: '/a.ts' }),
      selection: { anchor: 4, head: 9 },
      scrollTop: 120,
    };
    expect(restoreCodeState(saved)).toEqual(saved);
  });

  it('rejects state that does not match the schema', () => {
    expect(() => restoreCodeState({ bufferId: '' })).toThrow();
    expect(() =>
      restoreCodeState({ ...createCodeState(), selection: { anchor: -1, head: 0 } }),
    ).toThrow();
    expect(() => restoreCodeState({ ...createCodeState(), location: { line: 0 } })).toThrow();
  });

  it('is the schema the tab kind uses', () => {
    expect(codeKind.id).toBe('code');
    expect(codeKind.titleKey).toBe('editor-code:title');
    expect(codeKind.stateSchema).toBe(codeStateSchema);
    expect(codeKind.create({ path: '/x' }).path).toBe('/x');
  });
});

describe('renderer module', () => {
  function register(): {
    handlers: FileHandler[];
    commands: string[];
    settings: string[];
    kinds: string[];
  } {
    const handlers: FileHandler[] = [];
    const commands: string[] = [];
    const settings: string[] = [];
    const kinds: string[] = [];
    const registry: RendererRegistry = {
      registerTabKind: (kind) => void kinds.push(kind.id),
      registerCommand: (command) => void commands.push(command.id),
      registerSetting: (setting) => void settings.push(setting.key),
      registerTranslations: () => undefined,
      registerFileHandler: (handler) => void handlers.push(handler),
      registerSidebarView: () => undefined,
    };
    rendererModule.register(registry);
    return { handlers, commands, settings, kinds };
  }

  it('registers the kind, commands, settings and one file handler', () => {
    const result = register();
    expect(result.kinds).toEqual(['code']);
    expect(result.commands).toEqual([
      'code.goToLine',
      'code.toggleWordWrap',
      'code.openPreview',
      'code.openTree',
      'code.formatDocument',
    ]);
    expect(result.settings).toEqual(['code.fontSize', 'code.tabSize', 'code.wordWrap']);
    expect(result.handlers).toHaveLength(1);
  });

  it('file handler accepts any file and builds init and path', () => {
    const handler = register().handlers[0]!;
    expect(handler.kindId).toBe('code');
    expect(handler.extensions).toBe('*');
    expect(handler.priority).toBe(0);
    expect(handler.maxBytes).toBe(MAX_OPEN_FILE_BYTES);
    expect(handler.createInit('/a/b.txt')).toEqual({ path: '/a/b.txt' });
    const init = handler.createInit('/a/b.txt', { line: 5 });
    expect(init).toEqual({ path: '/a/b.txt', location: { line: 5 } });
    const state = codeKind.create(init as never);
    expect(handler.pathOf(state)).toBe('/a/b.txt');
    expect(handler.pathOf({ nonsense: true })).toBeNull();
  });
});
