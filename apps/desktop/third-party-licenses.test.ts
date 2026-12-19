import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const scriptPath = resolve(__dirname, '../../scripts/generate-third-party-licenses.mjs');

describe('generate-third-party-licenses', () => {
  let tempDir: string | undefined;

  afterEach(() => {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  it('writes LICENSE, NOTICE, and deterministic THIRD-PARTY-LICENSES.txt for production deps', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'boafodesk-licenses-'));
    const runOne = join(tempDir, 'run-one');
    const runTwo = join(tempDir, 'run-two');

    execFileSync(process.execPath, [scriptPath, '--out', runOne], { stdio: 'pipe' });
    execFileSync(process.execPath, [scriptPath, '--out', runTwo], { stdio: 'pipe' });

    for (const file of ['LICENSE', 'NOTICE', 'THIRD-PARTY-LICENSES.txt']) {
      expect(existsSync(join(runOne, file))).toBe(true);
      expect(readFileSync(join(runOne, file), 'utf8').length).toBeGreaterThan(0);
    }

    const first = readFileSync(join(runOne, 'THIRD-PARTY-LICENSES.txt'), 'utf8');
    const second = readFileSync(join(runTwo, 'THIRD-PARTY-LICENSES.txt'), 'utf8');
    expect(first).toBe(second);

    for (const expected of [
      'pdfjs-dist@',
      '@novnc/novnc@',
      'jsonc-parser@',
      'khroma@',
      'ssh2@',
      'react@',
    ]) {
      expect(first).toContain(expected);
    }
    expect(first).not.toMatch(/^@boafodesk\//m);
  }, 30_000);
});
