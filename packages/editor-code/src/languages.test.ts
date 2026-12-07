import { describe, expect, it } from 'vitest';
import { matchLanguage } from './languages';

describe('matchLanguage', () => {
  it('matches by file name and extension', () => {
    expect(matchLanguage('/src/app.ts')?.name).toBe('TypeScript');
    expect(matchLanguage('C:\\work\\main.py')?.name).toBe('Python');
    expect(matchLanguage('/notes/readme.md')?.name).toBe('Markdown');
    expect(matchLanguage('/repo/Dockerfile')?.name).toBe('Dockerfile');
  });

  it('returns null for plain text, unknown files and untitled documents', () => {
    expect(matchLanguage('/logs/app.log')).toBeNull();
    expect(matchLanguage('/data/file.unknownext')).toBeNull();
    expect(matchLanguage(null)).toBeNull();
  });

  it('loads the grammar lazily', async () => {
    const support = await matchLanguage('/a/b.json')!.load();
    expect(support.language.name).toBe('json');
  });
});
