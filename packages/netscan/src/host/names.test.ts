import { describe, expect, it } from 'vitest';
import { cleanHostName } from './names';

describe('cleanHostName', () => {
  it('keeps host names and drops the trailing dot', () => {
    expect(cleanHostName('router.lan.')).toBe('router.lan');
    expect(cleanHostName('my_host-2.example')).toBe('my_host-2.example');
  });

  it('refuses names with other characters', () => {
    expect(cleanHostName('a b')).toBeNull();
    expect(cleanHostName('=cmd|x')).toBeNull();
    expect(cleanHostName('')).toBeNull();
  });
});
