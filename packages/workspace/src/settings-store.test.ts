import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { SettingDefinition } from '@kentedesk/contracts';
import { SettingsFileStore } from './settings-store';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kd-settings-'));
  file = join(dir, 'settings.json');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const definitions = new Map<string, SettingDefinition>([
  [
    'updates.enabled',
    { key: 'updates.enabled', titleKey: 't', schema: z.boolean(), defaultValue: true },
  ],
  [
    'editor.fontSize',
    {
      key: 'editor.fontSize',
      titleKey: 't',
      schema: z.number().int().min(6).max(72),
      defaultValue: 13,
    },
  ],
]);

const create = (errors: unknown[] = []) =>
  new SettingsFileStore({
    file,
    definitions: () => definitions,
    delayMs: 0,
    onError: (e) => errors.push(e),
  });

describe('SettingsFileStore', () => {
  it('gives defaults without a file', async () => {
    const store = create();
    await store.load();
    expect(store.getAll()).toEqual({ 'updates.enabled': true, 'editor.fontSize': 13 });
  });

  it('reads the flat file and falls back to defaults for invalid values', async () => {
    writeFileSync(
      file,
      JSON.stringify({ 'updates.enabled': false, 'editor.fontSize': 'big', other: 1 }),
    );
    const store = create();
    await store.load();
    expect(store.get('updates.enabled')).toBe(false);
    expect(store.get('editor.fontSize')).toBe(13);
  });

  it('logs a broken file and uses defaults', async () => {
    writeFileSync(file, '{oops');
    const errors: unknown[] = [];
    const store = create(errors);
    await store.load();
    expect(store.get('updates.enabled')).toBe(true);
    expect(errors).toHaveLength(1);
  });

  it('copies a broken file to settings.json.bak before writing a new one', async () => {
    writeFileSync(file, '{oops');
    const store = create();
    await store.load();
    store.set('updates.enabled', false);
    await store.flush();
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe('{oops');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ 'updates.enabled': false });
  });

  it('validates set, refuses unknown keys and keeps keys it does not know', async () => {
    writeFileSync(file, JSON.stringify({ 'plugin.thing': 'kept' }));
    const store = create();
    await store.load();
    expect(() => store.set('nope', 1)).toThrow('Unknown setting');
    expect(() => store.get('nope')).toThrow('Unknown setting');
    expect(() => store.set('editor.fontSize', 200)).toThrow('Invalid value');
    store.set('editor.fontSize', 16);
    await store.flush();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      'plugin.thing': 'kept',
      'editor.fontSize': 16,
    });
  });

  it('tells listeners about changes', async () => {
    const store = create();
    const one = vi.fn();
    const any = vi.fn();
    const off = store.onChange('editor.fontSize', one);
    store.onAnyChange(any);
    store.set('editor.fontSize', 20);
    off();
    store.set('editor.fontSize', 21);
    expect(one).toHaveBeenCalledTimes(1);
    expect(one).toHaveBeenCalledWith(20);
    expect(any).toHaveBeenLastCalledWith('editor.fontSize', 21);
  });
});
