import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SecretStore } from '@kentedesk/contracts';
import { RestoreStore } from './restore-store';
import { saveSessions, sessionCwd } from './save-sessions';
import { SessionTable } from './session-table';

const secrets: SecretStore = {
  available: () => true,
  get: () => Promise.resolve(null),
  set: () => Promise.resolve(),
  delete: () => Promise.resolve(),
  deletePrefix: () => Promise.resolve(),
  seal: (data) => Buffer.from(data),
  unseal: (data) => Buffer.from(data).toString(),
};

describe('saving sessions', () => {
  let dir: string;
  let store: RestoreStore;
  const none = (): Promise<string | null> => Promise.resolve(null);

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kentedesk-save-'));
    store = new RestoreStore(dir, () => secrets);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('prefers the OSC 7 folder, then the process folder, then the start folder', async () => {
    const table = new SessionTable(1000);
    const record = table.add('s1', 1, 'r1', '/start');
    record.pid = 7;
    const lookup = (pid: number): Promise<string | null> =>
      Promise.resolve(pid === 7 ? '/from-process' : null);
    expect(await sessionCwd(record, lookup)).toBe('/from-process');
    expect(await sessionCwd(record, none)).toBe('/start');
    table.append('s1', '\x1b]7;file://h/from-osc\x07');
    expect(await sessionCwd(record, lookup)).toBe('/from-osc');
  });

  it('saves only sessions with a restoreId, capped to the last lines', async () => {
    const table = new SessionTable(10_000_000);
    const withId = table.add('s1', 1, 'restore-1', '/start');
    table.add('s2', 1, null, '/other');
    const lines = Array.from({ length: 10_050 }, (_, i) => `line ${i}`).join('\r\n');
    table.append('s1', lines + '\r\n');
    const result = await saveSessions([withId, ...table.clear().slice(1)], store, none);
    expect(result).toEqual({ saved: 1, failed: [] });
    expect(await readdir(dir)).toEqual(['restore-1.bin']);
    const saved = await store.take('restore-1');
    expect(saved?.cwd).toBe('/start');
    expect(saved?.scrollback.split('\r\n')).toHaveLength(10_001);
    expect(saved?.scrollback.startsWith('line 50\r\n')).toBe(true);
  });

  it('reports a failing save and still saves the others', async () => {
    const table = new SessionTable(1000);
    const bad = table.add('s1', 1, '../bad');
    const good = table.add('s2', 1, 'good');
    const result = await saveSessions([bad, good], store, none);
    expect(result.saved).toBe(1);
    expect(result.failed).toHaveLength(1);
  });
});
