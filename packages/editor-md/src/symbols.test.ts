import { describe, expect, it } from 'vitest';
import { extractHeadings, headingName } from './symbols';

function outline(markdown: string) {
  return extractHeadings(markdown).map((s) => [
    s.level,
    s.name,
    'line' in s.location ? s.location.line : null,
  ]);
}

describe('extractHeadings', () => {
  it('finds ATX headings with their lines', () => {
    expect(outline('# One\n\ntext\n\n### Three ###\n')).toEqual([
      [1, 'One', 1],
      [3, 'Three', 5],
    ]);
  });

  it('finds setext headings on their first text line', () => {
    expect(outline('Title\n=====\n\nSub\ntitle\n---\n')).toEqual([
      [1, 'Title', 1],
      [2, 'Sub title', 4],
    ]);
  });

  it('skips code fences, math blocks and front matter', () => {
    const text =
      '---\ntitle: x\n# not\n---\n```\n# no\n```\n~~~~\n# no\n~~~~\n$$\n# no\n$$\n## Yes\n';
    expect(outline(text)).toEqual([[2, 'Yes', 14]]);
  });

  it('does not take a list or a rule for a setext heading', () => {
    expect(outline('- item\n---\n\n***\n')).toEqual([]);
  });

  it('needs a space after the hashes', () => {
    expect(outline('#tag\n####### seven\n')).toEqual([]);
  });

  it('handles CRLF line endings', () => {
    expect(outline('a\r\n\r\n## B\r\n')).toEqual([[2, 'B', 3]]);
  });
});

describe('headingName', () => {
  it('drops inline syntax', () => {
    expect(headingName('Use `code` and **bold** [link](x) \\*star')).toBe(
      'Use code and bold link *star',
    );
  });

  it('drops single emphasis but keeps underscores inside words', () => {
    expect(headingName('Middle *em* and _also_ in snake_case_name')).toBe(
      'Middle em and also in snake_case_name',
    );
  });
});
