import { describe, expect, it } from 'vitest';
import { parseLsofCwd } from './process-cwd';

describe('parseLsofCwd', () => {
  it('reads the folder from field output', () => {
    expect(parseLsofCwd('p4242\nfcwd\nn/Users/me/My Project\n')).toBe('/Users/me/My Project');
  });

  it('returns null without a name line', () => {
    expect(parseLsofCwd('')).toBeNull();
    expect(parseLsofCwd('p1\nfcwd\n')).toBeNull();
    expect(parseLsofCwd('n\n')).toBeNull();
  });
});
