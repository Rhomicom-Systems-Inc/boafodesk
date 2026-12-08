import { app } from 'electron';

const SMOKE_TIMEOUT_MS = 20_000;
const MARKER = 'BOAFODESK_PTY_OK';

export const SMOKE_FLAG = '--smoke-test';

async function checkSqlite(): Promise<void> {
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(':memory:');
  try {
    const row = db.prepare('SELECT 40 + 2 AS answer').get() as { answer: number } | undefined;
    if (row?.answer !== 42) throw new Error(`unexpected sqlite result: ${JSON.stringify(row)}`);
  } finally {
    db.close();
  }
}

async function checkPty(): Promise<void> {
  const pty = await import('node-pty');
  const isWindows = process.platform === 'win32';
  const file = isWindows ? 'cmd.exe' : '/bin/sh';
  const args = isWindows ? ['/c', `echo ${MARKER}`] : ['-c', `echo ${MARKER}`];
  await new Promise<void>((resolve, reject) => {
    const term = pty.spawn(file, args, { name: 'xterm-256color', cols: 80, rows: 24 });
    let output = '';
    term.onData((data) => {
      output += data;
      if (output.includes(MARKER)) resolve();
    });
    term.onExit(() => {
      if (!output.includes(MARKER)) reject(new Error(`pty exited without the marker: ${output}`));
    });
  });
}

async function attempt(
  check: () => Promise<void>,
  errors: string[],
  label: string,
): Promise<boolean> {
  try {
    await check();
    return true;
  } catch (error) {
    errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/**
 * Loads each native module and uses it once, prints one JSON line and exits.
 * Exit code 0 means both modules work, 1 means a check failed or timed out.
 */
export async function runSmokeTest(): Promise<void> {
  const errors: string[] = [];
  const timeout = new Promise<boolean[]>((resolve) => {
    setTimeout(() => {
      errors.push(`timed out after ${SMOKE_TIMEOUT_MS} ms`);
      resolve([false, false]);
    }, SMOKE_TIMEOUT_MS).unref();
  });
  const checks = Promise.all([
    attempt(checkSqlite, errors, 'sqlite'),
    attempt(checkPty, errors, 'pty'),
  ]);
  const [sqlite, pty] = await Promise.race([checks, timeout]);
  const ok = sqlite && pty;
  const report = {
    ok,
    sqlite,
    pty,
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    ...(errors.length > 0 ? { errors } : {}),
  };
  process.stdout.write(`${JSON.stringify(report)}\n`);
  app.exit(ok ? 0 : 1);
}
