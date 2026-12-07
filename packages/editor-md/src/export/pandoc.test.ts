import { posix, win32 } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildPandocArgs,
  createPandocProbe,
  findPandoc,
  parsePandocVersion,
  pandocCandidates,
  pandocFailure,
  pandocSupportsSandbox,
  PANDOC_READER,
  PANDOC_RECHECK_MS,
  type RunProcess,
} from './pandoc';

describe('buildPandocArgs', () => {
  it('builds sandboxed docx arguments', () => {
    expect(buildPandocArgs({ format: 'docx', outputPath: '/o/a.docx', title: 'T' })).toEqual([
      '--sandbox',
      '-f',
      PANDOC_READER,
      '-t',
      'docx',
      '-o',
      '/o/a.docx',
    ]);
  });

  it('turns off raw HTML, raw TeX and YAML metadata blocks in the reader', () => {
    expect(PANDOC_READER).toContain('-raw_html');
    expect(PANDOC_READER).toContain('-raw_tex');
    expect(PANDOC_READER).toContain('-yaml_metadata_block');
  });

  it('adds the title for epub', () => {
    const args = buildPandocArgs({ format: 'epub', outputPath: '/o/a.epub', title: 'My book' });
    expect(args).toContain('--sandbox');
    expect(args).not.toContain('--resource-path');
    expect(args.slice(-2)).toEqual(['--metadata', 'title=My book']);
  });
});

describe('pandoc version gate', () => {
  it('reads the version from the first line of --version', () => {
    expect(parsePandocVersion('pandoc 3.1.2')).toEqual([3, 1]);
    expect(parsePandocVersion('pandoc.exe 2.19')).toEqual([2, 19]);
    expect(parsePandocVersion('nothing')).toBeNull();
    expect(parsePandocVersion(null)).toBeNull();
  });

  it('accepts 2.15 and later and refuses older or unreadable versions', () => {
    expect(pandocSupportsSandbox('pandoc 2.15')).toBe(true);
    expect(pandocSupportsSandbox('pandoc 2.19.2')).toBe(true);
    expect(pandocSupportsSandbox('pandoc 3.0')).toBe(true);
    expect(pandocSupportsSandbox('pandoc 2.14.2')).toBe(false);
    expect(pandocSupportsSandbox('pandoc 1.19')).toBe(false);
    expect(pandocSupportsSandbox('pandoc')).toBe(false);
    expect(pandocSupportsSandbox(null)).toBe(false);
  });
});

describe('pandocCandidates', () => {
  it('lists PATH folders before the common locations on macOS and Linux', () => {
    const list = pandocCandidates('darwin', { PATH: '/a:/b' });
    expect(list).toEqual(
      ['/a', '/b', '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].map((f) =>
        posix.join(f, 'pandoc'),
      ),
    );
  });

  it('adds the Windows install folders', () => {
    const list = pandocCandidates('win32', {
      Path: 'C:\\bin;D:\\tools',
      LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
      ProgramFiles: 'C:\\Program Files',
    });
    expect(list.every((entry) => entry.endsWith('pandoc.exe'))).toBe(true);
    expect(list).toHaveLength(4);
    expect(list[0]).toContain('bin');
    expect(list[2]).toContain('AppData');
    expect(list[3]).toContain('Program Files');
    expect(list[0]).toBe(win32.join('C:\\bin', 'pandoc.exe'));
  });
});

describe('findPandoc', () => {
  it('returns the first existing candidate', () => {
    const second = posix.join('/b', 'pandoc');
    const found = findPandoc('linux', { PATH: '/a:/b' }, (p) => p === second || p.includes('usr'));
    expect(found).toBe(second);
  });

  it('returns null when nothing exists', () => {
    expect(findPandoc('linux', { PATH: '/a' }, () => false)).toBeNull();
  });
});

describe('pandocFailure', () => {
  it('trims stderr to 500 characters', () => {
    const error = pandocFailure({ code: 64, stdout: '', stderr: `  ${'x'.repeat(900)}\n` });
    expect(error.message).toContain('exit code 64');
    expect(error.message.length).toBeLessThan(560);
  });
});

describe('createPandocProbe', () => {
  const ok: RunProcess = async () => ({ code: 0, stdout: 'pandoc 3.1\nmore', stderr: '' });

  it('runs once and caches a positive answer', async () => {
    const run = vi.fn(ok);
    const probe = createPandocProbe({ find: () => '/bin/pandoc', run, now: () => 0 });
    expect(await probe()).toEqual({ available: true, version: 'pandoc 3.1' });
    await probe();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('caches a negative answer for a minute, then checks again', async () => {
    let time = 0;
    let installed: string | null = null;
    const run = vi.fn(ok);
    const probe = createPandocProbe({ find: () => installed, run, now: () => time });
    expect(await probe()).toEqual({ available: false, version: null });
    installed = '/bin/pandoc';
    time = PANDOC_RECHECK_MS - 1;
    expect((await probe()).available).toBe(false);
    time = PANDOC_RECHECK_MS;
    expect((await probe()).available).toBe(true);
  });

  it('reports unavailable when pandoc fails to run', async () => {
    const probe = createPandocProbe({
      find: () => '/bin/pandoc',
      run: () => Promise.reject(new Error('boom')),
      now: () => 0,
    });
    expect((await probe()).available).toBe(false);
  });
});
