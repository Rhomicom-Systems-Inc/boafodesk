import { afterEach, describe, expect, it } from 'vitest';
import { createMarkdownEditor, type MarkdownEditor } from './editor';

const open: MarkdownEditor[] = [];

async function make(markdown: string, preserveSource = false): Promise<MarkdownEditor> {
  const host = document.createElement('div');
  document.body.append(host);
  const editor = await createMarkdownEditor(host, markdown, { preserveSource });
  open.push(editor);
  return editor;
}

function nodeNames(editor: MarkdownEditor): string[] {
  const names: string[] = [];
  editor.view.state.doc.descendants((node) => {
    names.push(node.type.name);
  });
  return names;
}

afterEach(async () => {
  for (const editor of open.splice(0)) await editor.destroy();
  document.body.innerHTML = '';
});

describe('math', () => {
  const sources = [
    ['a block', '$$\nE = mc^2\n$$\n'],
    ['a block with markdown characters', '$$\na_1 * b_2 \\\\ \\{x\\}\n$$\n'],
    ['a block with a longer fence', '$$$\nx\n$$$\n'],
    ['an empty block', '$$\n$$\n'],
    ['inline math', 'Let $a_1*b_2$ be small.\n'],
    ['inline math with two dollars', 'Show $$x^2$$ inline.\n'],
    ['inline math with an escaped dollar', 'Cost $\\$5 + x$ here.\n'],
    ['math in a block quote', '> $$\n> x^2\n> $$\n'],
    ['math in a list', '- item\n\n  $$\n  y\n  $$\n'],
  ] as const;

  for (const [name, source] of sources) {
    it(`round-trips ${name} through the serializer`, async () => {
      const editor = await make(source);
      expect(editor.getMarkdown()).toBe(source);
    });
  }

  it('parses math into math nodes', async () => {
    const editor = await make('Inline $x$ here.\n\n$$\ny\n$$\n');
    const names = nodeNames(editor);
    expect(names).toContain('math_inline');
    expect(names).toContain('math_block');
  });

  it('keeps prices as text', async () => {
    const editor = await make('It costs $5 and $6 today.\n');
    expect(nodeNames(editor)).not.toContain('math_inline');
    expect(editor.getMarkdown()).toBe('It costs $5 and $6 today.\n');
  });

  it('keeps a dollar after a space as text', async () => {
    const editor = await make('Pay $ 5 now.\n');
    expect(nodeNames(editor)).not.toContain('math_inline');
  });
});

describe('mermaid and code fences', () => {
  it('keeps a mermaid block byte for byte', async () => {
    const source = '```mermaid\ngraph TD\n  A[start] -->|go| B{x?}\n```\n';
    const editor = await make(source);
    expect(editor.getMarkdown()).toBe(source);
  });

  it('keeps the info string after the language', async () => {
    const source = '```js title="a.js"\nlet a = 1;\n```\n';
    const editor = await make(source);
    expect(editor.getMarkdown()).toBe(source);
  });
});

describe('createMarkdownEditor', () => {
  it('returns the source unchanged with source preservation', async () => {
    const source = '* a\n* b\n\n_x_ and __y__\n\n|a|b|\n|-|-|\n|1|2|\r\n';
    const editor = await make(source, true);
    expect(editor.getMarkdown()).toBe(source);
  });

  it('replaces the document with setMarkdown', async () => {
    const editor = await make('# One\n', true);
    editor.setMarkdown('# Two\n\ntext\n');
    expect(editor.getMarkdown()).toBe('# Two\n\ntext\n');
  });

  it('reports changes', async () => {
    let changes = 0;
    const host = document.createElement('div');
    document.body.append(host);
    const editor = await createMarkdownEditor(host, 'text\n', { onChange: () => changes++ });
    open.push(editor);
    const { view } = editor;
    view.dispatch(view.state.tr.insertText('!', 5));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(changes).toBeGreaterThan(0);
    expect(editor.getMarkdown()).toBe('text!\n');
  });
});
