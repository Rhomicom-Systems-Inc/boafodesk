import { describe, expect, it } from 'vitest';
import { parseAddress, type ResolvedLink, type SavedSessionRef } from '@boafodesk/contracts';
import { createSshTabState, profileTabStateSchema, restoreSshTabState } from './tab-state';

function link(text: string, session: SavedSessionRef | null = null): ResolvedLink {
  const parsed = parseAddress(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return { ...parsed, text, session, tunnel: null };
}

describe('createSshTabState from an address', () => {
  it('waits for the user when no saved session matched', () => {
    expect(createSshTabState({ link: link('ssh://me@host:2222') })).toEqual({
      target: { host: 'host', port: 2222, username: 'me' },
      title: '',
      confirm: true,
    });
  });

  it('uses the saved session main matched', () => {
    expect(createSshTabState({ link: link('ssh://host', { id: 'p1', name: 'Host' }) })).toEqual({
      target: { profileId: 'p1' },
      title: '',
    });
  });
});

describe('restoreSshTabState', () => {
  it('reads a profile target and fills the title', () => {
    expect(restoreSshTabState({ target: { profileId: 'p1' } })).toEqual({
      target: { profileId: 'p1' },
      title: '',
    });
  });

  it('keeps the connection id and title', () => {
    expect(
      restoreSshTabState({ target: { host: 'h', port: 22 }, title: 'h', connectionId: 'c1' }),
    ).toEqual({ target: { host: 'h', port: 22 }, title: 'h', connectionId: 'c1' });
  });

  it('drops unknown fields', () => {
    expect(restoreSshTabState({ target: { profileId: 'p' }, extra: 1 })).toEqual({
      target: { profileId: 'p' },
      title: '',
    });
  });

  it('accepts an old text target', () => {
    expect(restoreSshTabState({ target: 'me@example.com:2222' }).target).toEqual({
      host: 'example.com',
      port: 2222,
      username: 'me',
    });
  });

  it.each([
    undefined,
    null,
    'text',
    {},
    { target: {} },
    { target: { host: '' } },
    { target: { host: 'h', port: 70000 } },
    { target: 'two words' },
    { target: { profileId: 'p' }, connectionId: '' },
  ])('throws for %j', (saved) => {
    expect(() => restoreSshTabState(saved)).toThrow();
  });
});

describe('createSshTabState', () => {
  it('needs a target', () => {
    expect(() => createSshTabState()).toThrow();
    expect(createSshTabState({ target: { host: 'h' } }).title).toBe('');
  });
});

describe('profileTabStateSchema', () => {
  it('allows an empty state for a new profile', () => {
    expect(profileTabStateSchema.parse({})).toEqual({});
  });
});
