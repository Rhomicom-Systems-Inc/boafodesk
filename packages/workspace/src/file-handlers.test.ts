import { describe, expect, it } from 'vitest';
import type { FileHandler } from '@boafodesk/contracts';
import { baseName, chooseFileHandler, extensionOf } from './file-handlers';

function handler(
  kindId: string,
  priority: number,
  extensions: readonly string[] | '*',
  maxBytes?: number,
): FileHandler {
  return {
    kindId,
    priority,
    extensions,
    ...(maxBytes !== undefined ? { maxBytes } : {}),
    createInit: (path) => ({ path }),
    pathOf: () => null,
  };
}

const code = handler('code', 0, '*', 1000);
const markdown = handler('markdown', 10, ['md', 'markdown'], 500);

describe('extensionOf', () => {
  it('returns the lower-case extension of the file name only', () => {
    expect(extensionOf('/notes/Read.ME.MD')).toBe('md');
    expect(extensionOf('C:\\docs\\a.Txt')).toBe('txt');
    expect(extensionOf('/a.b/Makefile')).toBe('');
    expect(extensionOf('/home/me/.gitignore')).toBe('');
  });

  it('takes the base name with either separator', () => {
    expect(baseName('/a/b/c.md')).toBe('c.md');
    expect(baseName('C:\\a\\c.md')).toBe('c.md');
  });
});

describe('chooseFileHandler', () => {
  const handlers = [code, markdown];

  it('prefers the higher priority', () => {
    expect(chooseFileHandler(handlers, '/a/b.md', 10)).toBe(markdown);
  });

  it('falls back to a catch-all handler for other extensions', () => {
    expect(chooseFileHandler(handlers, '/a/b.ts', 10)).toBe(code);
  });

  it('skips handlers whose size limit the file exceeds', () => {
    expect(chooseFileHandler(handlers, '/a/b.md', 800)).toBe(code);
    expect(chooseFileHandler(handlers, '/a/b.md', 5000)).toBeNull();
  });

  it('honors an explicit kind', () => {
    expect(chooseFileHandler(handlers, '/a/b.md', 10, 'code')).toBe(code);
    expect(chooseFileHandler(handlers, '/a/b.ts', 10, 'markdown')).toBeNull();
  });

  it('keeps registration order on a tie', () => {
    const first = handler('first', 5, '*');
    const second = handler('second', 5, '*');
    expect(chooseFileHandler([first, second], '/x', 1)).toBe(first);
  });
});
