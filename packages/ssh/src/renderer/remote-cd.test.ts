import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { MAX_CD_COMMAND_LENGTH, remoteCdCommand } from './remote-cd';

/**
 * Reads one POSIX shell word made only of single-quoted spans and \' escapes.
 * Throws on anything else outside the quotes, so a shell would see no
 * separator, substitution or operator there.
 */
function unquotePosix(word: string): string {
  let result = '';
  let i = 0;
  while (i < word.length) {
    if (word[i] === "'") {
      const end = word.indexOf("'", i + 1);
      if (end === -1) throw new Error(`Unclosed quote in ${word}`);
      result += word.slice(i + 1, end);
      i = end + 1;
    } else if (word.startsWith("\\'", i)) {
      result += "'";
      i += 2;
    } else {
      throw new Error(`Unquoted ${JSON.stringify(word[i])} in ${word}`);
    }
  }
  return result;
}

describe('remoteCdCommand', () => {
  it('single-quotes a plain folder and ends the line with a carriage return', () => {
    expect(remoteCdCommand('/home/me/projects')).toBe("cd '/home/me/projects'\r");
    expect(remoteCdCommand('/')).toBe("cd '/'\r");
    expect(remoteCdCommand('/srv/my files/é 漢字')).toBe("cd '/srv/my files/é 漢字'\r");
  });

  it("escapes embedded single quotes as '\\''", () => {
    expect(remoteCdCommand("/home/me/Bob's files")).toBe("cd '/home/me/Bob'\\''s files'\r");
    expect(remoteCdCommand("/a/''/b")).toBe("cd '/a/'\\'''\\''/b'\r");
  });

  it('keeps shell syntax inside the quotes', () => {
    for (const folder of [
      '/tmp/$(touch pwned)',
      '/tmp/`touch pwned`',
      '/tmp/a; touch pwned',
      '/tmp/a && touch pwned',
      '/tmp/a | tee x',
      '/tmp/${HOME}',
      '/tmp/*',
      '/tmp/a > b',
      '/tmp/"quoted"',
      '/tmp/#comment',
      "/tmp/'; touch pwned; '",
      "/tmp/'$(touch pwned)'",
    ]) {
      const command = remoteCdCommand(folder);
      expect(command, folder).not.toBeNull();
      expect(command!.startsWith('cd ') && command!.endsWith('\r'), folder).toBe(true);
      expect(unquotePosix(command!.slice(3, -1)), folder).toBe(folder);
    }
  });

  it('refuses folders with control characters, newlines or ESC', () => {
    for (const folder of [
      '/tmp/a\ntouch pwned',
      '/tmp/a\rtouch pwned',
      '/tmp/a\r\ntouch pwned',
      '/tmp/a\x1b[31m',
      '/tmp/a\x1b]7;file:///etc\x07',
      '/tmp/a\x00b',
      '/tmp/a\tb',
      '/tmp/a\x7fb',
      '/tmp/a\x9bb',
      '/tmp/a\u2028b',
      '/tmp/a\u2029b',
      "/tmp/'\n touch pwned\n'",
    ]) {
      expect(remoteCdCommand(folder), JSON.stringify(folder)).toBeNull();
    }
  });

  it('refuses characters that other common shells treat as special inside single quotes', () => {
    // fish: backslash escapes a quote inside single quotes.
    expect(remoteCdCommand("/tmp/\\'; touch pwned; echo \\'")).toBeNull();
    expect(remoteCdCommand('/tmp/a\\b')).toBeNull();
    // csh and tcsh: history expansion.
    expect(remoteCdCommand('/tmp/!!')).toBeNull();
    // PowerShell: curly single quotes.
    expect(remoteCdCommand('/tmp/\u2019; touch pwned; \u2018')).toBeNull();
  });

  it('refuses relative paths, paths that could be read as options, and empty input', () => {
    expect(remoteCdCommand('')).toBeNull();
    expect(remoteCdCommand('relative/dir')).toBeNull();
    expect(remoteCdCommand('-P')).toBeNull();
    expect(remoteCdCommand('~/dir')).toBeNull();
    expect(remoteCdCommand('C:/Users/me')).toBeNull();
    expect(remoteCdCommand(undefined as unknown as string)).toBeNull();
  });

  it('refuses very long folders', () => {
    const fits = `/${'a'.repeat(MAX_CD_COMMAND_LENGTH - 7)}`;
    expect(remoteCdCommand(fits)?.length).toBe(MAX_CD_COMMAND_LENGTH);
    expect(remoteCdCommand(`${fits}a`)).toBeNull();
    expect(remoteCdCommand(`/${'x'.repeat(100_000)}`)).toBeNull();
    // Each quote grows to four characters, which counts against the limit.
    expect(remoteCdCommand(`/${"'".repeat(1500)}`)).toBeNull();
  });

  it.skipIf(process.platform === 'win32')(
    'makes sh change into exactly the hostile folder and run nothing else',
    () => {
      for (const folder of [
        "/tmp/it's here",
        '/tmp/$(echo pwned)',
        '/tmp/`echo pwned`',
        "/tmp/'; echo pwned; '",
        '/tmp/a"b"c',
      ]) {
        const command = remoteCdCommand(folder)!;
        // Replace cd with printf so the folder need not exist.
        const script = `${command.replace(/^cd /, "printf '%s' ").slice(0, -1)}\n`;
        const output = execFileSync('/bin/sh', ['-c', script], { encoding: 'utf8' });
        expect(output).toBe(folder);
      }
    },
  );
});
