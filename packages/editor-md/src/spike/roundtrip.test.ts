import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { remarkCtx } from '@milkdown/kit/core';
import { afterAll, describe, expect, it } from 'vitest';
import { createMarkdownEditor, type MarkdownEditor } from '../editor';
import {
  type Difference,
  firstChangedLine,
  firstDifference,
  type MdNode,
  normalizationKind,
  normalizeTree,
  type Outcome,
} from './roundtrip-analysis';

/*
 * M0 spike, pass mark (a): the corpus round-trips with zero unintended
 * changes. Three runs:
 * 1. source preservation on, no edit (what the app ships with);
 * 2. source preservation off, no edit (the serializer alone, which writes
 *    every block that a user edits);
 * 3. source preservation on, one character typed into one paragraph: every
 *    byte outside that paragraph must stay.
 * Set SPIKE_REPORT=<file> to write the full results as JSON.
 */

const corpusDir = join(import.meta.dirname, '../../fixtures/corpus/');
const files = readdirSync(corpusDir)
  .filter((name) => name.endsWith('.md'))
  .sort();

interface FileResult {
  file: string;
  outcome: Outcome;
  normalization?: string;
  difference?: Difference;
  firstLine?: { line: number; before: string; after: string } | null;
}

interface EditResult {
  file: string;
  /**
   * kept: every byte outside the paragraph is the same.
   * outside normalized: bytes outside changed, the meaning did not.
   */
  status: 'kept' | 'outside normalized' | 'meaning differs' | 'no paragraph';
  detail?: string;
}

const report: {
  preserved: FileResult[];
  serializer: FileResult[];
  edit: EditResult[];
} = { preserved: [], serializer: [], edit: [] };

function parse(editor: MarkdownEditor, markdown: string): MdNode {
  const processor = editor.editor.action((ctx) => ctx.get(remarkCtx));
  return processor.parse(markdown) as unknown as MdNode;
}

async function withEditor<T>(
  markdown: string,
  preserveSource: boolean,
  run: (editor: MarkdownEditor) => T,
): Promise<T> {
  const host = document.createElement('div');
  document.body.append(host);
  const editor = await createMarkdownEditor(host, markdown, { preserveSource });
  try {
    return run(editor);
  } finally {
    await editor.destroy();
    host.remove();
  }
}

function classify(file: string, source: string, editor: MarkdownEditor): FileResult {
  const output = editor.getMarkdown();
  if (output === source) return { file, outcome: 'identical' };
  const difference = firstDifference(
    normalizeTree(parse(editor, source)),
    normalizeTree(parse(editor, output)),
  );
  const firstLine = firstChangedLine(source, output);
  if (!difference) {
    return {
      file,
      outcome: 'normalized',
      normalization: normalizationKind(source, output),
      firstLine,
    };
  }
  return { file, outcome: 'damaged', difference, firstLine };
}

const SKIPPED_IN_PLAIN_TEXT = new Set(['html', 'inlineMath', 'image', 'footnoteReference']);

/** The text of a paragraph as the editor shows it: inline atoms have none. */
function plainText(node: MdNode): string {
  if (SKIPPED_IN_PLAIN_TEXT.has(node.type)) return '';
  if (node.type === 'text' || node.type === 'inlineCode') return node.value ?? '';
  return (node.children ?? []).map(plainText).join('');
}

/**
 * Types one character at the end of the middle paragraph that the editor
 * and the text agree on, then checks the text around it and the meaning.
 */
function editOneParagraph(file: string, source: string, editor: MarkdownEditor): EditResult {
  const { view } = editor;
  const editorParagraphs: Array<{ text: string; end: number }> = [];
  view.state.doc.forEach((node, offset) => {
    if (node.type.name === 'paragraph' && node.content.size > 0) {
      editorParagraphs.push({ text: node.textContent, end: offset + node.nodeSize - 1 });
    }
  });
  const candidates = (parse(editor, source).children ?? []).filter((node) => {
    if (node.type !== 'paragraph') return false;
    const text = plainText(node);
    return text !== '' && editorParagraphs.filter((p) => p.text === text).length === 1;
  });
  const paragraph = candidates[Math.floor(candidates.length / 2)];
  const target = paragraph && editorParagraphs.find((p) => p.text === plainText(paragraph));
  const position = paragraph?.['position'] as
    { start: { offset: number }; end: { offset: number } } | undefined;
  if (!paragraph || !target || !position) return { file, status: 'no paragraph' };

  view.dispatch(view.state.tr.insertText('Q', target.end));
  const output = editor.getMarkdown();

  // Where a writer would put the character: after the last visible one.
  let insertAt = position.end.offset;
  while (insertAt > position.start.offset && /[ \t]/.test(source.charAt(insertAt - 1))) insertAt--;
  const ideal = source.slice(0, insertAt) + 'Q' + source.slice(insertAt);
  const diff = firstDifference(
    normalizeTree(parse(editor, ideal)),
    normalizeTree(parse(editor, output)),
  );
  if (diff) return { file, status: 'meaning differs', detail: JSON.stringify(diff) };

  const before = source.slice(0, position.start.offset);
  const after = source.slice(position.end.offset);
  if (output.startsWith(before) && output.endsWith(after)) return { file, status: 'kept' };
  return {
    file,
    status: 'outside normalized',
    detail: JSON.stringify(firstChangedLine(ideal, output)),
  };
}

function count(results: FileResult[], outcome: Outcome): number {
  return results.filter((r) => r.outcome === outcome).length;
}

afterAll(() => {
  const target = process.env['SPIKE_REPORT'];
  if (target) writeFileSync(target, JSON.stringify(report, null, 2));
});

// Each test below runs the whole 200-file corpus through an editor, which can take
// more than the default 5 seconds on a slow CI runner.
const CORPUS_TIMEOUT_MS = 30_000;

describe('Milkdown round-trip corpus', { timeout: CORPUS_TIMEOUT_MS }, () => {
  it('has 200 files', () => {
    expect(files).toHaveLength(200);
  });

  it('returns every unedited file byte for byte with source preservation', async () => {
    for (const file of files) {
      const source = readFileSync(corpusDir + file, 'utf8');
      report.preserved.push(await withEditor(source, true, (ed) => classify(file, source, ed)));
    }
    const damaged = report.preserved.filter((r) => r.outcome !== 'identical');
    expect(damaged.map((r) => r.file)).toEqual([]);
  });

  it('measures what the serializer alone writes', async () => {
    for (const file of files) {
      const source = readFileSync(corpusDir + file, 'utf8');
      report.serializer.push(await withEditor(source, false, (ed) => classify(file, source, ed)));
    }
    const total =
      count(report.serializer, 'identical') +
      count(report.serializer, 'normalized') +
      count(report.serializer, 'damaged');
    expect(total).toBe(files.length);
  });

  it('keeps the meaning and the bytes around an edited paragraph', async () => {
    for (const file of files) {
      const source = readFileSync(corpusDir + file, 'utf8');
      report.edit.push(await withEditor(source, true, (ed) => editOneParagraph(file, source, ed)));
    }
    const damaged = report.edit.filter((r) => r.status === 'meaning differs');
    expect(damaged.map((r) => `${r.file}: ${r.detail ?? ''}`)).toEqual([]);
    // Reference links and blank-line runs next to the edit stay as written.
    const moved = report.edit.filter((r) => r.status === 'outside normalized');
    expect(moved.map((r) => `${r.file}: ${r.detail ?? ''}`)).toEqual([]);
  });
});
