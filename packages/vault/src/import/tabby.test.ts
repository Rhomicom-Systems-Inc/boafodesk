import { describe, expect, it } from 'vitest';
import { ImportFormatError, MAX_ENTRIES } from './common';
import { fixture } from './fixture';
import { parseTabby } from './tabby';

describe('parseTabby', () => {
  const result = parseTabby(fixture('tabby-config.yaml'));
  const byName = (name: string) => result.entries.find((entry) => entry.name === name);

  it('reads host, port, user, key and group name', () => {
    expect(byName('Bastion')).toEqual({
      kind: 'ssh',
      name: 'Bastion',
      folder: 'Production',
      host: 'bastion.example.com',
      port: 2222,
      username: 'jump',
      identityFile: '/home/me/.ssh/id_ed25519',
    });
  });

  it('resolves a jump host profile', () => {
    expect(byName('Database')).toMatchObject({
      host: 'db.internal',
      port: 22,
      jumpHost: { host: 'bastion.example.com', port: 2222, username: 'jump' },
    });
  });

  it('imports without an unresolved jump host and says so', () => {
    expect(byName('Lost jump')?.jumpHost).toBeUndefined();
    expect(result.skipped).toContainEqual({
      name: 'Lost jump',
      reason: 'Imported without its jump host, which was not found.',
    });
  });

  it('accepts a quoted port, unicode names and a slash in a group name', () => {
    expect(byName('Lab 日本')).toMatchObject({ port: 2022, folder: 'Lab - Test' });
  });

  it('skips unsupported types and missing hosts, and ignores built-in shells', () => {
    expect(result.skipped).toContainEqual({
      name: 'Old switch',
      reason: 'The telnet profile type is not supported.',
    });
    expect(result.skipped).toContainEqual({
      name: 'USB serial',
      reason: 'The serial profile type is not supported.',
    });
    expect(result.skipped).toContainEqual({ name: 'No host', reason: 'The profile has no host.' });
    expect(result.skipped.some((s) => s.name === 'Command Prompt')).toBe(false);
    expect(result.entries).toHaveLength(4);
  });

  it('imports no password', () => {
    expect(result.entries.every((entry) => entry.password === undefined)).toBe(true);
  });

  it('reports malformed YAML without quoting the file', () => {
    const bad = 'profiles:\n  - id: a\n    secretvalue: [unclosed\n';
    expect(() => parseTabby(bad)).toThrow(ImportFormatError);
    try {
      parseTabby(bad);
    } catch (error) {
      expect((error as Error).message).not.toContain('secretvalue');
    }
  });

  it('rejects a file that is not a mapping', () => {
    expect(() => parseTabby('- a\n- b\n')).toThrow(/not a Tabby config/);
  });

  it('does not run custom tags and limits aliases', () => {
    const tagged = 'profiles:\n  - type: !!js/function "x"\n';
    expect(() => parseTabby(tagged)).not.toThrow(/function/);
    const bomb = [
      'a: &a [x, x, x, x, x, x, x, x, x, x]',
      'b: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a, *a]',
      'c: [*b, *b, *b, *b, *b, *b, *b, *b, *b, *b, *b, *b]',
    ].join('\n');
    expect(() => parseTabby(bomb)).toThrow();
  });

  it('caps entries and input size', () => {
    const profile = '  - {type: ssh, name: n, options: {host: h}}\n';
    const out = parseTabby(`profiles:\n${profile.repeat(MAX_ENTRIES + 3)}`);
    expect(out.entries).toHaveLength(MAX_ENTRIES);
    expect(() => parseTabby('a'.repeat(10 * 1024 * 1024 + 1))).toThrow(/10 MB/);
  });
});
