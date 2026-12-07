import { describe, expect, it } from 'vitest';
import { sshProfileSchema } from '@kentedesk/contracts';
import {
  draftFromProfile,
  emptyDraft,
  secretChange,
  validateProfileDraft,
  type ProfileDraft,
} from './profile-draft';

function valid(): ProfileDraft {
  return {
    ...emptyDraft('p1'),
    name: 'Prod',
    folder: ' work // prod ',
    host: 'example.com',
    port: '2222',
    username: 'deploy',
  };
}

describe('validateProfileDraft', () => {
  it('builds a profile and cleans the folder', () => {
    const result = validateProfileDraft(valid());
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    expect(result.profile).toMatchObject({
      id: 'p1',
      name: 'Prod',
      folder: 'work/prod',
      host: 'example.com',
      port: 2222,
      username: 'deploy',
      useAgent: true,
      keepAliveInterval: 30,
    });
  });

  it('reports every bad field with a translation key', () => {
    const result = validateProfileDraft({
      ...valid(),
      name: ' ',
      host: '',
      port: '0',
      keepAliveInterval: '9999',
      jumpHosts: [{ host: 'bad host', port: 'x', username: '' }],
    });
    expect(result).toEqual({
      ok: false,
      errors: {
        name: 'errNameRequired',
        host: 'errHostRequired',
        port: 'errPort',
        keepAliveInterval: 'errKeepAlive',
        'jump.0.host': 'errHostInvalid',
        'jump.0.port': 'errPort',
      },
    });
  });

  it('keeps jump host profile ids and drops empty optional fields', () => {
    const draft = valid();
    draft.jumpHosts = [{ host: 'bastion', port: '22', username: '', profileId: 'p0' }];
    const result = validateProfileDraft(draft);
    if (!result.ok) throw new Error('expected a valid profile');
    expect(result.profile.jumpHosts).toEqual([{ host: 'bastion', port: 22, profileId: 'p0' }]);
    expect(result.profile.identityFile).toBeUndefined();
    expect(result.profile.proxyCommand).toBeUndefined();
  });
});

describe('draftFromProfile', () => {
  it('round-trips a profile', () => {
    const profile = sshProfileSchema.parse({
      id: 'p',
      name: 'n',
      host: 'h',
      identityFile: '/k',
      proxyCommand: 'nc %h %p',
      forwards: [{ type: 'dynamic', bindPort: 1080 }],
      jumpHosts: [{ host: 'j', username: 'u' }],
    });
    const result = validateProfileDraft(draftFromProfile(profile));
    expect(result).toEqual({ ok: true, profile });
  });
});

describe('secretChange', () => {
  it('saves, clears or keeps', () => {
    expect(secretChange('new', false)).toBe('new');
    expect(secretChange('', true)).toBeNull();
    expect(secretChange('typed', true)).toBeNull();
    expect(secretChange('', false)).toBeUndefined();
  });
});
