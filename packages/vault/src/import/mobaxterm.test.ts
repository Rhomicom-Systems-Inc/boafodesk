import { describe, expect, it } from 'vitest';
import { ImportFormatError, MAX_ENTRIES } from './common';
import { fixture } from './fixture';
import { parseMobaXterm } from './mobaxterm';

describe('parseMobaXterm', () => {
  const result = parseMobaXterm(fixture('MobaXterm.ini'));
  const byName = (name: string) => result.entries.find((entry) => entry.name === name);

  it('reads SSH sessions at the top level', () => {
    expect(byName('Plain SSH')).toEqual({
      kind: 'ssh',
      name: 'Plain SSH',
      folder: '',
      host: 'ssh1.example.com',
      port: 22,
      username: 'root',
    });
    expect(byName('Default user')?.username).toBeUndefined();
  });

  it('uses SubRep as the folder, with backslashes as separators', () => {
    expect(byName('Build host')).toMatchObject({
      folder: 'Work/Servers',
      host: 'build.example.com',
      port: 2200,
      username: 'builder',
    });
  });

  it('maps SFTP to ssh and FTP to ftp', () => {
    expect(byName('Secure files')).toMatchObject({ kind: 'ssh', host: 'sftp.example.com' });
    expect(byName('Files')).toMatchObject({
      kind: 'ftp',
      host: 'ftp.example.com',
      port: 21,
      security: 'none',
      username: 'ftpuser',
    });
  });

  it('keeps unicode names', () => {
    expect(byName('Zürich Büro 日本')).toMatchObject({ host: 'zh.example.com' });
  });

  it('skips other session types, missing hosts and bad ports', () => {
    expect(result.skipped).toContainEqual({
      name: 'Telnet box',
      reason: 'The Telnet session type is not supported.',
    });
    expect(result.skipped).toContainEqual({
      name: 'Remote desktop',
      reason: 'The RDP session type is not supported.',
    });
    expect(result.skipped).toContainEqual({
      name: 'Serial line',
      reason: 'The serial session type is not supported.',
    });
    expect(result.skipped).toContainEqual({
      name: 'Bad entry',
      reason: 'The session has no host.',
    });
    expect(result.skipped).toContainEqual({ name: 'Bad port', reason: 'The port is not valid.' });
  });

  it('notes sessions whose password is encrypted, and imports no password', () => {
    const notes = result.skipped.filter((s) => s.reason.includes('encrypted by MobaXterm'));
    expect(notes.map((n) => n.name).sort()).toEqual(['Files', 'Plain SSH']);
    expect(result.entries.every((entry) => entry.password === undefined)).toBe(true);
  });

  it('ignores other sections, keys and empty folders', () => {
    expect(result.entries).toHaveLength(6);
  });

  it('refuses a file with no bookmarks section', () => {
    expect(() => parseMobaXterm('\u0000\u0001 not an ini [[[ =')).toThrow(ImportFormatError);
    expect(() => parseMobaXterm('')).toThrow(ImportFormatError);
    expect(parseMobaXterm('[Bookmarks]\n')).toEqual({ entries: [], skipped: [] });
  });

  it('caps entries and input size', () => {
    const lines = Array.from({ length: MAX_ENTRIES + 3 }, (_, i) => `s${i}=#109#0%h%22%u%`);
    const out = parseMobaXterm(['[Bookmarks]', 'SubRep=', ...lines].join('\n'));
    expect(out.entries).toHaveLength(MAX_ENTRIES);
    expect(out.skipped).toHaveLength(1);
    expect(() => parseMobaXterm('a'.repeat(10 * 1024 * 1024 + 1))).toThrow(/10 MB/);
  });
});
