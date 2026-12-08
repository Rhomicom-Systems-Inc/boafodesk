import { describe, expect, it } from 'vitest';
import {
  HARDENED_ENTITLEMENTS,
  createConfig,
  hasNotarizationCredentials,
  macSigning,
  windowsSigning,
} from './electron-builder';

const developerId = { CSC_LINK: 'base64-p12', APPLE_TEAM_ID: 'ABCDE12345' };
const apiKey = { APPLE_API_KEY: '/tmp/key.p8', APPLE_API_KEY_ID: 'KEYID', APPLE_API_ISSUER: 'x' };

describe('macSigning', () => {
  it('signs ad hoc without the hardened runtime when no certificate is given', () => {
    expect(macSigning({})).toEqual({
      mac: { identity: '-', hardenedRuntime: false },
      buildInfo: undefined,
    });
    expect(macSigning({ CSC_LINK: '  ', APPLE_TEAM_ID: 'ABCDE12345' }).mac.identity).toBe('-');
  });

  it('turns on the hardened runtime and records the Team ID with a certificate', () => {
    const signing = macSigning({ ...developerId, ...apiKey });
    expect(signing.mac).toEqual({
      hardenedRuntime: true,
      entitlements: HARDENED_ENTITLEMENTS,
      entitlementsInherit: HARDENED_ENTITLEMENTS,
    });
    expect(signing.buildInfo).toEqual({ macTeamId: 'ABCDE12345' });
    expect(macSigning({ CSC_NAME: 'Example', APPLE_TEAM_ID: 'ABCDE12345' }).buildInfo).toEqual({
      macTeamId: 'ABCDE12345',
    });
  });

  it('skips notarization when its credentials are missing', () => {
    expect(macSigning(developerId).mac.notarize).toBe(false);
  });

  it('refuses a certificate without a valid Team ID', () => {
    expect(() => macSigning({ CSC_LINK: 'x' })).toThrow('APPLE_TEAM_ID');
    expect(() => macSigning({ CSC_LINK: 'x', APPLE_TEAM_ID: 'abc"; evil' })).toThrow(
      'APPLE_TEAM_ID',
    );
  });
});

describe('hasNotarizationCredentials', () => {
  it('needs all three API key values or an Apple ID with its password', () => {
    expect(hasNotarizationCredentials(apiKey)).toBe(true);
    expect(hasNotarizationCredentials({ ...apiKey, APPLE_API_ISSUER: '' })).toBe(false);
    expect(
      hasNotarizationCredentials({ APPLE_ID: 'a@example.com', APPLE_APP_SPECIFIC_PASSWORD: 'p' }),
    ).toBe(true);
    expect(hasNotarizationCredentials({ APPLE_ID: 'a@example.com' })).toBe(false);
  });
});

describe('windowsSigning', () => {
  it('stays unsigned and stops a build that asks for signing before it is wired', () => {
    expect(windowsSigning({})).toEqual({ signExecutable: false });
    expect(() => windowsSigning({ BOAFODESK_WIN_SIGNING: 'artifact-signing' })).toThrow(
      'not wired yet',
    );
  });
});

describe('createConfig', () => {
  it('keeps the unsigned build as before', () => {
    const config = createConfig({});
    expect(config.mac).toMatchObject({ identity: '-', hardenedRuntime: false });
    expect(config.win).toMatchObject({ signExecutable: false });
    expect(config.extraMetadata).toEqual({ dependencies: { 'electron-updater': '6.8.11' } });
    expect(config.linux?.target).toEqual(['AppImage', 'deb', 'rpm']);
  });

  it('writes the build info only into signed builds', () => {
    const config = createConfig({ ...developerId, ...apiKey });
    expect(config.mac).not.toHaveProperty('identity');
    expect(config.extraMetadata.boafodeskBuild).toEqual({ macTeamId: 'ABCDE12345' });
  });

  it('gives the Flatpak the permissions an editor with SSH needs and no more', () => {
    expect(createConfig({}).flatpak?.finishArgs).toEqual([
      '--socket=wayland',
      '--socket=fallback-x11',
      '--share=ipc',
      '--device=dri',
      '--share=network',
      '--socket=ssh-auth',
      '--talk-name=org.freedesktop.secrets',
      '--filesystem=home',
    ]);
  });
});
