import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  FILE_ASSOCIATIONS,
  HARDENED_ENTITLEMENTS,
  LINUX_MIME_TYPES,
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

  it('associates the planned text types as an alternate handler, without script types', () => {
    const config = createConfig({});
    const extensions = (config.fileAssociations as typeof FILE_ASSOCIATIONS).flatMap(
      (association) => association.ext,
    );
    expect(extensions).toEqual([
      'md',
      'markdown',
      'txt',
      'log',
      'json',
      'yaml',
      'yml',
      'toml',
      'ini',
      'conf',
      'csv',
      'xml',
    ]);
    for (const association of FILE_ASSOCIATIONS) {
      expect(association).toMatchObject({ role: 'Editor', rank: 'Alternate' });
      // A mimeType here would install a MIME database entry over the standard type.
      expect(association.mimeType).toBeUndefined();
    }
    for (const script of ['js', 'ts', 'ps1', 'sh', 'py']) expect(extensions).not.toContain(script);
  });

  it('lists MIME types for the installed Linux packages but not the AppImage', () => {
    const config = createConfig({});
    expect(config.deb?.mimeTypes).toEqual(LINUX_MIME_TYPES);
    expect(config.rpm?.mimeTypes).toEqual(LINUX_MIME_TYPES);
    expect(config.flatpak?.mimeTypes).toEqual(LINUX_MIME_TYPES);
    expect(config.linux?.mimeTypes).toBeUndefined();
    expect(config.appImage?.mimeTypes).toBeUndefined();
  });

  it('keeps the Windows installer per user, so it registers no associations', () => {
    expect(createConfig({}).nsis?.perMachine).toBe(false);
  });

  it('keeps electronVersion and electron-updater aligned with pnpm-workspace.yaml', () => {
    const root = resolve(__dirname, '../..');
    const workspace = parse(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')) as {
      catalog: Record<string, string>;
    };
    const updaterYaml = parse(
      readFileSync(join(__dirname, 'e2e/updater/electron-builder.updater.yml'), 'utf8'),
    ) as {
      electronVersion: string;
      extraMetadata: { dependencies: Record<string, string> };
    };
    const config = createConfig({});
    expect(config.electronVersion).toBe(workspace.catalog['electron']);
    expect(config.extraMetadata.dependencies['electron-updater']).toBe(
      workspace.catalog['electron-updater'],
    );
    expect(String(updaterYaml.electronVersion)).toBe(workspace.catalog['electron']);
    expect(updaterYaml.extraMetadata.dependencies['electron-updater']).toBe(
      workspace.catalog['electron-updater'],
    );
  });

  it('stages LICENSE, NOTICE, and THIRD-PARTY-LICENSES.txt as extraResources outside app.asar', () => {
    const config = createConfig({});
    expect(config.files).toContain('!out/licenses/**');
    expect(config.extraResources).toEqual([
      { from: 'out/licenses/LICENSE', to: 'LICENSE' },
      { from: 'out/licenses/NOTICE', to: 'NOTICE' },
      { from: 'out/licenses/THIRD-PARTY-LICENSES.txt', to: 'THIRD-PARTY-LICENSES.txt' },
    ]);
  });
});

describe('address links', () => {
  it('registers no protocol handler with the OS', () => {
    expect(createConfig({})).not.toHaveProperty('protocols');
    expect(createConfig({ ...developerId, ...apiKey })).not.toHaveProperty('protocols');
    const root = resolve(__dirname, '../..');
    const sources = ['apps/desktop/src', 'packages']
      .flatMap((dir) =>
        readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' }).map((file) =>
          join(root, dir, file),
        ),
      )
      .filter((file) => /\.tsx?$/.test(file) && !file.includes('node_modules'));
    expect(sources.length).toBeGreaterThan(100);
    const handlers = sources.filter((file) =>
      /setAsDefaultProtocolClient|'open-url'/.test(readFileSync(file, 'utf8')),
    );
    expect(handlers).toEqual([]);
  });
});
