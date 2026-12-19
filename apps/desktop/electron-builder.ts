// Packaging for every Boafodesk target. electron-builder loads this file (through jiti) when no
// --config is given.
//
// Signing turns on only when its secrets are in the environment, so a build without them is
// ad-hoc signed on macOS and unsigned on Windows, as before M5. This is a TypeScript file rather
// than YAML because YAML cannot branch on environment variables.
import type {
  Configuration,
  FileAssociation,
  MacConfiguration,
  WindowsConfiguration,
} from 'electron-builder';

export type BuildEnv = Readonly<Record<string, string | undefined>>;

/** Entitlements for the hardened runtime. See the comments in the file for each key. */
export const HARDENED_ENTITLEMENTS = 'build/entitlements.mac.hardened.plist';

/** Written into the packaged package.json so the updater knows which Team ID to verify. */
export interface BuildInfo {
  readonly macTeamId: string;
}

const TEAM_ID_PATTERN = /^[A-Z0-9]{10}$/;

function isSet(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** True when the environment holds a complete set of notarization credentials. */
export function hasNotarizationCredentials(env: BuildEnv): boolean {
  const apiKey = isSet(env['APPLE_API_KEY']) && isSet(env['APPLE_API_KEY_ID']);
  const apiIssuer = isSet(env['APPLE_API_ISSUER']);
  const appleId = isSet(env['APPLE_ID']) && isSet(env['APPLE_APP_SPECIFIC_PASSWORD']);
  return (apiKey && apiIssuer) || appleId;
}

export interface MacSigning {
  readonly mac: Pick<
    MacConfiguration,
    'identity' | 'hardenedRuntime' | 'entitlements' | 'entitlementsInherit' | 'notarize'
  >;
  readonly buildInfo: BuildInfo | undefined;
}

/**
 * Developer ID signing when a certificate is given (CSC_LINK, or CSC_NAME for one already in the
 * keychain), otherwise ad-hoc signing without the hardened runtime, which needs no account.
 * electron-builder notarizes by itself when the APPLE_* credentials are present.
 */
export function macSigning(env: BuildEnv): MacSigning {
  if (!isSet(env['CSC_LINK']) && !isSet(env['CSC_NAME'])) {
    // '-' selects ad-hoc signing. Hardened runtime with an ad-hoc identity rejects Electron's
    // own frameworks, so it stays off.
    return { mac: { identity: '-', hardenedRuntime: false }, buildInfo: undefined };
  }
  const teamId = env['APPLE_TEAM_ID']?.trim() ?? '';
  if (!TEAM_ID_PATTERN.test(teamId)) {
    throw new Error(
      'Signing for macOS needs APPLE_TEAM_ID: the 10-character Team ID of the Developer ID certificate.',
    );
  }
  return {
    mac: {
      hardenedRuntime: true,
      entitlements: HARDENED_ENTITLEMENTS,
      entitlementsInherit: HARDENED_ENTITLEMENTS,
      ...(hasNotarizationCredentials(env) ? {} : { notarize: false }),
    },
    buildInfo: { macTeamId: teamId },
  };
}

/**
 * Windows builds stay unsigned until the owner picks a signing service. This is the place to
 * add it: docs/release-checklist.md, "Windows signing", lists what each service needs. Setting
 * BOAFODESK_WIN_SIGNING before that stops the build, so a release never ships unsigned by
 * mistake while someone believes it is signed.
 */
export function windowsSigning(env: BuildEnv): Pick<WindowsConfiguration, 'signExecutable'> {
  if (isSet(env['BOAFODESK_WIN_SIGNING'])) {
    throw new Error(
      'Windows signing is not wired yet. See docs/release-checklist.md, "Windows signing".',
    );
  }
  // Skips signing but still writes the icon and version details into the .exe.
  return { signExecutable: false };
}

/**
 * Text types the app offers to open (0.8.5, decision record 0029). Script types are left out:
 * on Windows they change what a double-click runs, and to macOS and Linux `.ts` is a video type.
 * On macOS the app is an alternate handler and never takes over a type. NSIS writes associations
 * only for per-machine installs, so the per-user Windows installer registers none.
 */
export const FILE_ASSOCIATIONS: readonly FileAssociation[] = [
  { ext: ['md', 'markdown'], name: 'Markdown document' },
  { ext: ['txt', 'log'], name: 'Plain text' },
  { ext: 'json', name: 'JSON file' },
  { ext: ['yaml', 'yml'], name: 'YAML file' },
  { ext: 'toml', name: 'TOML file' },
  { ext: ['ini', 'conf'], name: 'Configuration file' },
  { ext: 'csv', name: 'CSV file' },
  { ext: 'xml', name: 'XML file' },
].map((association) => ({ ...association, role: 'Editor', rank: 'Alternate' }));

/**
 * The MIME types the Linux .desktop file lists for the same files. They are set on the .deb,
 * .rpm and Flatpak only: AppImage has no install step, so it gets none. They are kept out of
 * FILE_ASSOCIATIONS, where electron-builder would also install a MIME database entry that
 * redefines these standard types.
 */
export const LINUX_MIME_TYPES: readonly string[] = [
  'text/markdown',
  'text/plain',
  'text/x-log',
  'application/json',
  'application/yaml',
  'application/x-yaml',
  'application/toml',
  'text/csv',
  'application/xml',
  'text/xml',
];

export function createConfig(env: BuildEnv): Configuration {
  const signing = macSigning(env);
  return {
    appId: 'com.rhomicom.boafodesk',
    productName: 'Boafodesk',
    copyright: 'Copyright (c) Rhomicom Systems Inc.',
    directories: { output: 'release', buildResources: 'build' },

    // better-sqlite3 and node-pty are Node-API modules, so they load in Electron as built.
    npmRebuild: false,

    // electron-builder cannot read pnpm's "catalog:" versions for electron and electron-updater
    // and rejects them. Keep these two values equal to the entries in pnpm-workspace.yaml.
    electronVersion: '45.7.0',
    extraMetadata: {
      dependencies: { 'electron-updater': '6.8.11' },
      ...(signing.buildInfo ? { boafodeskBuild: signing.buildInfo } : {}),
    },

    fileAssociations: [...FILE_ASSOCIATIONS],

    asar: true,
    asarUnpack: [
      // Native code cannot run from inside an archive. node-pty also starts helper programs and
      // a worker script from disk, so it is unpacked as a whole.
      'node_modules/node-pty/**',
      'node_modules/better-sqlite3/**/*.node',
    ],

    // Only the bundled app and production dependencies go in. Workspace packages are already
    // bundled into out/, and native sources are only needed to compile.
    files: [
      'out/**',
      '!out/licenses/**',
      'package.json',
      '!node_modules/@boafodesk/**',
      // The renderer bundle carries pdf.js, its worker and its data files. The package itself
      // also holds pdf.sandbox, which runs PDF scripts, and the app must never ship it.
      '!node_modules/pdfjs-dist/**',
      '!node_modules/better-sqlite3/{deps,src}/**',
      '!node_modules/{better-sqlite3,node-pty}/build/**/{obj.target,.deps}/**',
      '!node_modules/node-pty/{deps,src,third_party,scripts,typings}/**',
      '!node_modules/node-pty/prebuilds/**/*.pdb',
      '!node_modules/**/*.{md,markdown,map,ts,mts,cts,tsbuildinfo}',
      '!node_modules/**/*.test.js',
      '!node_modules/**/{test,tests,__tests__,example,examples,.github}/**',
    ],

    extraResources: [
      { from: 'out/licenses/LICENSE', to: 'LICENSE' },
      { from: 'out/licenses/NOTICE', to: 'NOTICE' },
      { from: 'out/licenses/THIRD-PARTY-LICENSES.txt', to: 'THIRD-PARTY-LICENSES.txt' },
    ],

    afterPack: 'build/after-pack.cjs',

    mac: {
      category: 'public.app-category.developer-tools',
      // Built from docs/brand/ by scripts/build-icons.mjs.
      icon: 'build/icon.icns',
      // The architecture comes from the command line: --universal, --x64 or --arm64.
      target: ['dmg', 'zip'],
      ...signing.mac,
      gatekeeperAssess: false,
      // Both macOS prebuilds ship in the x64 and the arm64 build, byte-identical, and each is
      // loaded by its exact name. The universal merge cannot lipo them, so it copies them as is.
      x64ArchFiles: '**/{better-sqlite3/prebuilds/darwin-*.node,node-pty/prebuilds/darwin-*/*}',
      files: [
        '!node_modules/better-sqlite3/prebuilds/{win32,linux,linuxmusl}-*.node',
        '!node_modules/node-pty/prebuilds/win32-*/**',
      ],
      extendInfo: {
        NSLocalNetworkUsageDescription:
          'Boafodesk scans your local network to find devices and measure speed when you ask it to.',
      },
    },

    dmg: { sign: false },

    win: {
      icon: 'build/icon.ico',
      target: ['nsis'],
      files: [
        '!node_modules/better-sqlite3/prebuilds/{darwin,linux,linuxmusl}-*.node',
        '!node_modules/node-pty/prebuilds/darwin-*/**',
      ],
      ...windowsSigning(env),
    },

    nsis: {
      oneClick: false,
      perMachine: false,
      buildUniversalInstaller: false,
      allowToChangeInstallationDirectory: true,
      artifactName: '${productName}-${version}-win-${arch}-setup.${ext}',
    },

    linux: {
      category: 'Development',
      icon: 'build/icons',
      maintainer: 'Rhomicom Systems Inc.',
      // The npm package name is scoped, which makes a poor program name.
      executableName: 'boafodesk',
      // The Flatpak is built only when asked for on the command line: --linux flatpak.
      target: ['AppImage', 'deb', 'rpm'],
      files: [
        '!node_modules/better-sqlite3/prebuilds/{darwin,win32}-*.node',
        '!node_modules/node-pty/prebuilds/{darwin,win32}-*/**',
      ],
    },

    deb: { packageName: 'boafodesk', mimeTypes: [...LINUX_MIME_TYPES] },
    rpm: { packageName: 'boafodesk', mimeTypes: [...LINUX_MIME_TYPES] },

    // A test build, not a Flathub submission. Inside the sandbox the app offers no local
    // terminals (packages/terminal) and does not update itself (updater.ts).
    flatpak: {
      runtime: 'org.freedesktop.Platform',
      runtimeVersion: '25.08',
      sdk: 'org.freedesktop.Sdk',
      base: 'org.electronjs.Electron2.BaseApp',
      baseVersion: '25.08',
      mimeTypes: [...LINUX_MIME_TYPES],
      finishArgs: [
        // Windows: Wayland, with X11 only where Wayland is missing. ipc is shared memory for X11.
        '--socket=wayland',
        '--socket=fallback-x11',
        '--share=ipc',
        // GPU access for WebGL terminals and smooth scrolling.
        '--device=dri',
        // SSH, SFTP, FTP, the speed test and the IP scanner.
        '--share=network',
        // SSH agent authentication.
        '--socket=ssh-auth',
        // safeStorage keeps its key in the desktop's secret service.
        '--talk-name=org.freedesktop.secrets',
        // The editors open project folders anywhere in home and watch them, and SSH reads
        // ~/.ssh/config, known_hosts and keys. The file portal covers single files only.
        '--filesystem=home',
      ],
    },

    artifactName: '${productName}-${version}-${os}-${arch}.${ext}',

    publish: {
      provider: 'github',
      owner: 'Rhomicom-Systems-Inc',
      repo: 'boafodesk',
      releaseType: 'draft',
    },
  };
}

export default function config(): Configuration {
  return createConfig(process.env);
}
