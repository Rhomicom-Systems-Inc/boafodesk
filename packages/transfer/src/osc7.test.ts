import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { folderTrackingCommand } from './osc7';

function shellExists(shell: string): boolean {
  try {
    execFileSync(shell, ['-c', 'exit 0']);
    return true;
  } catch {
    return false;
  }
}

function run(shell: string, script: string, cwd: string): string {
  return execFileSync(shell, ['-c', script], { cwd, encoding: 'utf8', env: { HOSTNAME: 'box' } });
}

const ESC = String.fromCharCode(27);
const START = `${ESC}]7;file://`;
const END = `${ESC}\\`;

/** Splits shell output into the OSC 7 payloads and everything else. */
function splitOsc7(out: string): { payloads: string[]; rest: string } {
  const payloads: string[] = [];
  let rest = '';
  let index = 0;
  for (;;) {
    const start = out.indexOf(START, index);
    const end = start === -1 ? -1 : out.indexOf(END, start);
    if (end === -1) return { payloads, rest: rest + out.slice(index) };
    rest += out.slice(index, start);
    payloads.push(out.slice(start + START.length, end));
    index = end + END.length;
  }
}

describe('folderTrackingCommand', () => {
  const command = folderTrackingCommand();

  it('is one line that ends with a newline and starts with a space', () => {
    expect(command.startsWith(' ')).toBe(true);
    expect(command.endsWith('\n')).toBe(true);
    expect(command.slice(0, -1)).not.toContain('\n');
  });

  it('hooks zsh and bash and guards against a second hook', () => {
    expect(command).toContain('precmd_functions');
    expect(command).toContain('PROMPT_COMMAND');
    expect(command).toContain('*" __kd_osc7 "*');
    expect(command).toContain('*__kd_osc7*');
  });

  describe.each(['bash', 'zsh'])('in %s', (shell) => {
    const available = shellExists(shell);
    const hookCheck =
      shell === 'bash' ? 'printf "%s" "$PROMPT_COMMAND"' : 'printf "%s" "${precmd_functions[*]}"';

    it.skipIf(!available)('prints only the escape sequence and adds one hook', () => {
      const dir = mkdtempSync(join(tmpdir(), 'kd-osc7-'));
      try {
        const out = run(shell, `${command}\n${command}\n`, dir);
        const first = splitOsc7(out);
        expect(first.payloads).toHaveLength(2);
        expect(first.rest).toBe('');
        const hooks = splitOsc7(
          run(shell, `${command}\n${command}\n${command}\n${hookCheck}`, dir),
        );
        expect(hooks.rest.split('__kd_osc7').length - 1).toBe(1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it.skipIf(!available)('reports the folder, encoding a percent sign', () => {
      const root = mkdtempSync(join(tmpdir(), 'kd-osc7-'));
      try {
        const dir = join(realpathSync(root), '100% done');
        mkdirSync(dir);
        const out = run(shell, command, dir);
        const [reported = ''] = splitOsc7(out).payloads;
        expect(reported.startsWith('box')).toBe(true);
        expect(decodeURIComponent(reported.slice('box'.length))).toBe(dir);
        expect(reported).toContain('100%25 done');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });
});
