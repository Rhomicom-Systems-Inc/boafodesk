import { describe, expect, it } from 'vitest';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import {
  keepReferenceForm,
  type MdNode,
  normalizeLabel,
  restoreDefinitions,
} from './reference-links';

function parse(text: string): MdNode {
  return unified().use(remarkParse).parse(text) as unknown as MdNode;
}

describe('keepReferenceForm', () => {
  it('turns references with a definition into links that remember the label', () => {
    const tree = keepReferenceForm(
      parse('[a][Docs] [b][] ![c][docs]\n\n[docs]: /u "T"\n[b]: /b\n'),
    );
    const paragraph = tree.children?.[0];
    const [full, , collapsed, , image] = paragraph?.children ?? [];
    expect(full).toMatchObject({
      type: 'link',
      url: '/u',
      title: 'T',
      referenceLabel: 'Docs',
      referenceType: 'full',
    });
    expect(collapsed).toMatchObject({ type: 'link', url: '/b', referenceType: 'collapsed' });
    expect(image).toMatchObject({ type: 'image', url: '/u', alt: 'c', referenceType: 'full' });
  });

  it('leaves references without a definition alone', () => {
    const tree = keepReferenceForm(parse('[x][nothing]\n'));
    expect(tree.children?.[0]?.children?.[0]?.type).not.toBe('link');
  });
});

describe('normalizeLabel', () => {
  it('matches labels the way CommonMark does', () => {
    expect(normalizeLabel('  Foo\n  BAR ')).toBe(normalizeLabel('foo bar'));
  });
});

describe('restoreDefinitions', () => {
  it('adds definitions the output lost at the end', () => {
    const source = 'See [a][x].\n\n[x]: https://x.test\n[y]: /y "Y"\n';
    expect(restoreDefinitions(source, 'See [a][x]!\n', parse)).toBe(
      'See [a][x]!\n\n[x]: https://x.test\n[y]: /y "Y"\n',
    );
  });

  it('keeps output that still has its definitions', () => {
    const source = 'a\n\n[x]: /x\n';
    const output = 'b\n\n[x]: /x\n';
    expect(restoreDefinitions(source, output, parse)).toBe(output);
  });

  it('uses the line endings of the source', () => {
    expect(restoreDefinitions('a\r\n\r\n[x]: /x\r\n', 'b\r\n', parse)).toBe('b\r\n\r\n[x]: /x\r\n');
  });
});
