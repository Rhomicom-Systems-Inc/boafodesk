import { describe, expect, it } from 'vitest';
import { runStreaming } from './stream-command';

const node = process.execPath;
const script = (code: string): string[] => ['-e', code];

describe('runStreaming', () => {
  it('hands over each line and the exit code', async () => {
    const lines: string[] = [];
    const result = await runStreaming(
      node,
      script("process.stdout.write('one\\r\\ntwo\\nthree'); process.exit(3)"),
      {
        timeoutMs: 10_000,
        signal: new AbortController().signal,
        onLine: (line) => lines.push(line),
      },
    );
    expect(lines).toEqual(['one', 'two', 'three']);
    expect(result.code).toBe(3);
  });

  it('cuts long lines', async () => {
    const lines: string[] = [];
    await runStreaming(node, script("console.log('x'.repeat(10000))"), {
      timeoutMs: 10_000,
      signal: new AbortController().signal,
      onLine: (line) => lines.push(line),
    });
    expect(lines[0]).toHaveLength(4096);
  });

  it('runs with the C locale outside Windows', async () => {
    const lines: string[] = [];
    await runStreaming(node, script('console.log(process.env.LC_ALL)'), {
      timeoutMs: 10_000,
      signal: new AbortController().signal,
      onLine: (line) => lines.push(line),
    });
    expect(lines).toEqual([process.platform === 'win32' ? String(process.env['LC_ALL']) : 'C']);
  });

  it('kills a program past its time limit and resolves with no code', async () => {
    const result = await runStreaming(node, script('setInterval(() => undefined, 1000)'), {
      timeoutMs: 200,
      signal: new AbortController().signal,
      onLine: () => undefined,
    });
    expect(result.code).toBeNull();
  });

  it('rejects when cancelled or when the program is missing', async () => {
    const controller = new AbortController();
    const pending = runStreaming(node, script('setInterval(() => undefined, 1000)'), {
      timeoutMs: 10_000,
      signal: controller.signal,
      onLine: () => undefined,
    });
    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow('cancelled');
    await expect(
      runStreaming('/no/such/program', [], {
        timeoutMs: 1000,
        signal: new AbortController().signal,
        onLine: () => undefined,
      }),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
