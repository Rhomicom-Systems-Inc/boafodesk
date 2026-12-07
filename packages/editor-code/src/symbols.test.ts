import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { extractSymbols } from './symbols';
import { matchLanguage } from './languages';

async function symbolsOf(file: string, text: string) {
  const support = await matchLanguage(file)!.load();
  return extractSymbols(EditorState.create({ doc: text, extensions: [support] }));
}

const brief = (symbols: Awaited<ReturnType<typeof symbolsOf>>) =>
  symbols.map((s) => `${s.kind}:${s.name}:${s.level}`);

describe('extractSymbols', () => {
  it('finds TypeScript functions, classes, methods and top-level variables', async () => {
    const text = [
      'export const answer = 42;',
      'const add = (a: number) => a;',
      'function main() {',
      '  const local = 1;',
      '}',
      'class Box {',
      '  open() {}',
      '}',
      'interface Shape {}',
    ].join('\n');
    const symbols = await symbolsOf('a.ts', text);
    expect(brief(symbols)).toEqual([
      'variable:answer:1',
      'function:add:1',
      'function:main:1',
      'class:Box:1',
      'function:open:2',
      'class:Shape:1',
    ]);
    expect(symbols[3]!.location).toEqual({ line: 6, column: 1 });
    expect(symbols[4]!.location).toEqual({ line: 7, column: 3 });
  });

  it('finds Python definitions and top-level assignments', async () => {
    const symbols = await symbolsOf(
      'a.py',
      'LIMIT = 3\nclass A:\n  def run(self):\n    pass\ndef go():\n  pass\n',
    );
    expect(brief(symbols)).toEqual([
      'variable:LIMIT:1',
      'class:A:1',
      'function:run:2',
      'function:go:1',
    ]);
  });

  it('finds Go and Rust declarations', async () => {
    expect(
      brief(
        await symbolsOf('a.go', 'package main\nfunc f() {}\nfunc (r R) m() {}\ntype T struct{}\n'),
      ),
    ).toEqual(['function:f:1', 'function:m:1', 'class:T:1']);
    expect(brief(await symbolsOf('a.rs', 'fn f() {}\nstruct S {}\n'))).toEqual([
      'function:f:1',
      'class:S:1',
    ]);
  });

  it('lists Markdown headings with their level', async () => {
    const symbols = await symbolsOf('a.md', '# Title\n\ntext\n\n## Part two ##\n\nSetext\n---\n');
    expect(symbols.map((s) => [s.kind, s.name, s.level])).toEqual([
      ['heading', 'Title', 1],
      ['heading', 'Part two', 2],
      ['heading', 'Setext', 2],
    ]);
  });

  it('returns nothing without a language', () => {
    expect(extractSymbols(EditorState.create({ doc: 'function f() {}' }))).toEqual([]);
  });
});
