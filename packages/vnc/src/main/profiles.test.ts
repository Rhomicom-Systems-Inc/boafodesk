import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sshProfileSchema, type VncProfile } from '@boafodesk/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { Harness } from './test-support';
import { PROFILES_FILE } from './vnc-main';

const SECRET = 'hunter2-secret';
const KEY = 'vnc:p1:password';

function profile(overrides: Partial<VncProfile> = {}): VncProfile {
  return {
    id: 'p1',
    name: 'Office',
    folder: '',
    host: '10.0.0.5',
    port: 5900,
    route: { kind: 'direct' },
    hasPassword: false,
    ...overrides,
  };
}

let harness: Harness;
afterEach(() => harness.dispose());

describe('VNC profiles', () => {
  it('saves, lists and deletes profiles in vnc-profiles.json', async () => {
    harness = new Harness();
    const saved = await harness.invoke('vnc:profiles:save', { profile: profile() });
    expect(saved.hasPassword).toBe(false);
    expect(harness.broadcasts).toBe(1);
    expect(await harness.invoke('vnc:profiles:list', undefined)).toEqual([saved]);
    const file = JSON.parse(readFileSync(join(harness.userData, PROFILES_FILE), 'utf8'));
    expect(file.profiles).toHaveLength(1);

    await harness.invoke('vnc:profiles:delete', { profileId: 'p1' });
    expect(await harness.invoke('vnc:profiles:list', undefined)).toEqual([]);
    expect(harness.broadcasts).toBe(2);
  });

  it('keeps the password in the vault bound to the target, never in the file', async () => {
    harness = new Harness();
    const saved = await harness.invoke('vnc:profiles:save', {
      profile: profile({ hasPassword: false }),
      password: SECRET,
    });
    expect(saved.hasPassword).toBe(true);
    const stored = JSON.parse(harness.secrets.values.get(KEY) ?? 'null');
    expect(stored.password).toBe(SECRET);
    expect(typeof stored.target).toBe('string');
    expect(readFileSync(join(harness.userData, PROFILES_FILE), 'utf8')).not.toContain(SECRET);
  });

  it('ignores hasPassword from the request and reports whether a secret exists', async () => {
    harness = new Harness();
    const saved = await harness.invoke('vnc:profiles:save', {
      profile: profile({ hasPassword: true }),
    });
    expect(saved.hasPassword).toBe(false);
    await harness.invoke('vnc:profiles:save', { profile: profile(), password: SECRET });
    expect((await harness.invoke('vnc:profiles:list', undefined))[0]?.hasPassword).toBe(true);
    harness.secrets.values.delete(KEY);
    expect((await harness.invoke('vnc:profiles:list', undefined))[0]?.hasPassword).toBe(false);
  });

  it('keeps the password when saved without one and the target is the same', async () => {
    harness = new Harness();
    await harness.invoke('vnc:profiles:save', { profile: profile(), password: SECRET });
    const saved = await harness.invoke('vnc:profiles:save', {
      profile: profile({ name: 'Renamed', folder: 'Work' }),
    });
    expect(saved.hasPassword).toBe(true);
    expect(harness.secrets.values.has(KEY)).toBe(true);
  });

  it.each([
    ['host', { host: '10.0.0.6' }],
    ['port', { port: 5901 }],
    ['route', { route: { kind: 'ssh' as const, sshProfileId: 's1' } }],
  ])('deletes the password when the %s changes without a new one', async (_what, change) => {
    harness = new Harness();
    await harness.invoke('vnc:profiles:save', { profile: profile(), password: SECRET });
    const saved = await harness.invoke('vnc:profiles:save', { profile: profile(change) });
    expect(saved.hasPassword).toBe(false);
    expect(harness.secrets.values.has(KEY)).toBe(false);
  });

  it('binds a new password to the new target when the target changes with one', async () => {
    harness = new Harness();
    await harness.invoke('vnc:profiles:save', { profile: profile(), password: SECRET });
    const saved = await harness.invoke('vnc:profiles:save', {
      profile: profile({ host: '10.0.0.6' }),
      password: 'other',
    });
    expect(saved.hasPassword).toBe(true);
    expect(JSON.parse(harness.secrets.values.get(KEY) ?? 'null').password).toBe('other');
  });

  it('deletes the password on null', async () => {
    harness = new Harness();
    await harness.invoke('vnc:profiles:save', { profile: profile(), password: SECRET });
    const saved = await harness.invoke('vnc:profiles:save', { profile: profile(), password: null });
    expect(saved.hasPassword).toBe(false);
    expect(harness.secrets.values.has(KEY)).toBe(false);
  });

  it('binds an SSH route to the SSH profile host and port, and needs that profile', async () => {
    harness = new Harness();
    const route = { kind: 'ssh' as const, sshProfileId: 's1' };
    await expect(
      harness.invoke('vnc:profiles:save', { profile: profile({ route }), password: SECRET }),
    ).rejects.toThrow('no longer exists');
    harness.sshProfiles.push(
      sshProfileSchema.parse({ id: 's1', name: 'Jump', host: 'gw', port: 2222 }),
    );
    await harness.invoke('vnc:profiles:save', { profile: profile({ route }), password: SECRET });
    const stored = JSON.parse(harness.secrets.values.get(KEY) ?? 'null');
    expect(stored.target).toContain('gw');
    expect(stored.target).toContain('2222');
  });

  it('refuses to change a password while the vault is locked', async () => {
    harness = new Harness();
    await harness.invoke('vnc:profiles:save', { profile: profile(), password: SECRET });
    harness.secrets.unlocked = false;
    await expect(
      harness.invoke('vnc:profiles:save', { profile: profile(), password: 'new' }),
    ).rejects.toThrow('vault');
    await expect(
      harness.invoke('vnc:profiles:save', { profile: profile({ host: 'elsewhere' }) }),
    ).rejects.toThrow('vault');
    // A change that keeps the target needs no vault.
    const saved = await harness.invoke('vnc:profiles:save', { profile: profile({ name: 'X' }) });
    expect(saved.hasPassword).toBe(true);
  });

  it('deletes the saved password with the profile, and needs the vault for that', async () => {
    harness = new Harness();
    await harness.invoke('vnc:profiles:save', { profile: profile(), password: SECRET });
    harness.secrets.unlocked = false;
    await expect(harness.invoke('vnc:profiles:delete', { profileId: 'p1' })).rejects.toThrow(
      'Unlock the vault',
    );
    harness.secrets.unlocked = true;
    await harness.invoke('vnc:profiles:delete', { profileId: 'p1' });
    expect(harness.secrets.values.has(KEY)).toBe(false);
    await harness.invoke('vnc:profiles:delete', { profileId: 'p1' });
  });
});
