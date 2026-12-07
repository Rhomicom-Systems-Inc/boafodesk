import { describe, expect, it } from 'vitest';
import {
  migrate,
  parseSessionFile,
  SESSION_VERSION,
  type SessionMigration,
} from './session-schema';

const windowSession = {
  layout: { grid: {} },
  tabs: [{ id: 't1', kind: 'text', title: 'Text', state: { bufferId: 'b1' } }],
  activeTabId: 't1',
  sidebarView: null,
  dirtyTabs: 1,
};

const validFile = {
  version: SESSION_VERSION,
  windows: [
    {
      bounds: { x: 10, y: 20, width: 800, height: 600 },
      maximized: false,
      fullScreen: false,
      distractionFree: false,
      session: windowSession,
    },
    { bounds: null, maximized: true, fullScreen: false, distractionFree: false, session: null },
  ],
};

describe('parseSessionFile', () => {
  it('reads the current version', () => {
    const result = parseSessionFile(JSON.stringify(validFile));
    expect(result).toEqual({ ok: true, file: validFile });
  });

  it('rejects broken JSON, bad shapes, missing and future versions', () => {
    expect(parseSessionFile('{').ok).toBe(false);
    expect(parseSessionFile('[]').ok).toBe(false);
    expect(parseSessionFile(JSON.stringify({ windows: [] })).ok).toBe(false);
    expect(parseSessionFile(JSON.stringify({ version: 0, windows: [] })).ok).toBe(false);
    expect(
      parseSessionFile(JSON.stringify({ ...validFile, version: SESSION_VERSION + 1 })),
    ).toEqual({
      ok: false,
      error: `The session was written by a newer version (${SESSION_VERSION + 1})`,
    });
    expect(parseSessionFile(JSON.stringify({ version: 1, windows: [{ bounds: null }] })).ok).toBe(
      false,
    );
  });
});

describe('migrate', () => {
  // Two made-up steps: 1 renames "wins" to "windows", 2 adds a flag to each window.
  const steps: SessionMigration[] = [
    {
      from: 2,
      migrate: (data) => ({
        ...data,
        windows: (data['windows'] as object[]).map((w) => ({ ...w, flag: false })),
      }),
    },
    { from: 1, migrate: ({ wins, ...rest }) => ({ ...rest, windows: wins }) },
  ];

  it('applies each step in order up to the target', () => {
    expect(migrate({ version: 1, wins: [{ a: 1 }] }, steps, 3)).toEqual({
      ok: true,
      data: { version: 3, windows: [{ a: 1, flag: false }] },
    });
    expect(migrate({ version: 2, windows: [] }, steps, 3)).toEqual({
      ok: true,
      data: { version: 3, windows: [] },
    });
  });

  it('leaves current data alone and fails on a gap', () => {
    expect(migrate({ version: 3, windows: [] }, steps, 3)).toEqual({
      ok: true,
      data: { version: 3, windows: [] },
    });
    expect(migrate({ version: 1, wins: [] }, steps.slice(0, 1), 3)).toEqual({
      ok: false,
      error: 'No migration from session version 1',
    });
  });
});
