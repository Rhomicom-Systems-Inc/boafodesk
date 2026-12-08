import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  appBundlePath,
  declaredTeamId,
  developerIdRequirement,
  isDeveloperIdOf,
  parseCodesignDisplay,
  verifyMacSignature,
  type MacSignatureDeps,
  type RunResult,
} from './mac-signature';

const TEAM = 'ABCDE12345';
const EXEC = '/Applications/Boafodesk.app/Contents/MacOS/Boafodesk';

const developerIdDisplay = `Executable=${EXEC}
Identifier=com.rhomicom.boafodesk
Format=app bundle with Mach-O universal (x86_64 arm64)
CodeDirectory v=20500 size=646 flags=0x10000(runtime) hashes=9+7 location=embedded
Signature size=8991
Authority=Developer ID Application: Rhomicom Systems Inc. (${TEAM})
Authority=Developer ID Certification Authority
Authority=Apple Root CA
Timestamp=5 Dec 2026 at 01:15:40
Notarization Ticket=stapled
Info.plist entries=36
TeamIdentifier=${TEAM}
Runtime Version=26.0.0
Sealed Resources version=2 rules=13 files=74
Internal requirements count=1 size=188
`;

const adhocDisplay = `Executable=${EXEC}
Identifier=com.rhomicom.boafodesk
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20400 size=623 flags=0x2(adhoc) hashes=9+7 location=embedded
Signature=adhoc
Info.plist entries=33
TeamIdentifier=not set
Sealed Resources version=2 rules=13 files=74
`;

const selfSignedDisplay = `CodeDirectory v=20500 size=631 flags=0x10000(runtime) hashes=9+7 location=embedded
Authority=Boafodesk CI Test Signing
TeamIdentifier=not set
`;

describe('declaredTeamId', () => {
  it('reads the Team ID a signed build wrote', () => {
    expect(declaredTeamId({ name: 'x', boafodeskBuild: { macTeamId: TEAM } })).toBe(TEAM);
  });

  it('is undefined for unsigned builds and malformed values', () => {
    expect(declaredTeamId({ name: 'x' })).toBeUndefined();
    expect(declaredTeamId(null)).toBeUndefined();
    expect(declaredTeamId({ boafodeskBuild: 'yes' })).toBeUndefined();
    expect(declaredTeamId({ boafodeskBuild: { macTeamId: 'abc" or 1' } })).toBeUndefined();
  });
});

describe('appBundlePath', () => {
  it('finds the bundle around the executable', () => {
    expect(appBundlePath(EXEC)).toBe('/Applications/Boafodesk.app');
    expect(appBundlePath('/Users/a/My Apps/Boafodesk.app/Contents/MacOS/Boafodesk')).toBe(
      '/Users/a/My Apps/Boafodesk.app',
    );
  });

  it('is undefined outside a bundle', () => {
    expect(appBundlePath('/usr/local/bin/electron')).toBeUndefined();
    expect(appBundlePath('relative/Boafodesk.app/Contents/MacOS/Boafodesk')).toBeUndefined();
  });
});

describe('developerIdRequirement', () => {
  it('pins the Developer ID certificate and the team', () => {
    expect(developerIdRequirement(TEAM)).toBe(
      'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists' +
        ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' +
        ` and certificate leaf[subject.OU] = "${TEAM}"`,
    );
  });

  it('refuses anything that is not a Team ID', () => {
    expect(() => developerIdRequirement('X" or anchor apple')).toThrow('Invalid Team ID');
  });
});

describe('parseCodesignDisplay', () => {
  it('reads a Developer ID signature', () => {
    const details = parseCodesignDisplay(developerIdDisplay);
    expect(details).toEqual({
      teamId: TEAM,
      authorities: [
        `Developer ID Application: Rhomicom Systems Inc. (${TEAM})`,
        'Developer ID Certification Authority',
        'Apple Root CA',
      ],
      adhoc: false,
    });
    expect(isDeveloperIdOf(details, TEAM)).toBe(true);
    expect(isDeveloperIdOf(details, 'ZZZZZ99999')).toBe(false);
  });

  it('recognizes ad-hoc and self-signed signatures', () => {
    const adhoc = parseCodesignDisplay(adhocDisplay);
    expect(adhoc).toEqual({ teamId: undefined, authorities: [], adhoc: true });
    expect(isDeveloperIdOf(adhoc, TEAM)).toBe(false);
    const selfSigned = parseCodesignDisplay(selfSignedDisplay);
    expect(selfSigned.teamId).toBeUndefined();
    expect(isDeveloperIdOf(selfSigned, TEAM)).toBe(false);
  });

  it('rejects another certificate type that names the same team', () => {
    const text = developerIdDisplay.replace('Developer ID Application:', 'Apple Development:');
    expect(isDeveloperIdOf(parseCodesignDisplay(text), TEAM)).toBe(false);
  });
});

describe('verifyMacSignature', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function deps(
    packageJson: unknown,
    results: RunResult[],
  ): MacSignatureDeps & { calls: string[][] } {
    const calls: string[][] = [];
    return {
      calls,
      readPackageJson: async () => packageJson,
      execPath: EXEC,
      run: async (file, args) => {
        calls.push([file, ...args]);
        const next = results.shift();
        if (!next) throw new Error('unexpected run');
        return next;
      },
    };
  }

  const signedBuild = { boafodeskBuild: { macTeamId: TEAM } };
  const ok: RunResult = { code: 0, stdout: '', stderr: '' };

  it('is true when the build declares a team and codesign confirms it', async () => {
    const d = deps(signedBuild, [ok, { code: 0, stdout: '', stderr: developerIdDisplay }]);
    await expect(verifyMacSignature(d)).resolves.toBe(true);
    expect(d.calls).toEqual([
      [
        '/usr/bin/codesign',
        '--verify',
        '--strict',
        `-R=${developerIdRequirement(TEAM)}`,
        '/Applications/Boafodesk.app',
      ],
      ['/usr/bin/codesign', '--display', '--verbose=2', '/Applications/Boafodesk.app'],
    ]);
  });

  it('never runs codesign for a build that was not Developer ID signed', async () => {
    const d = deps({ name: 'x' }, []);
    await expect(verifyMacSignature(d)).resolves.toBe(false);
    expect(d.calls).toEqual([]);
  });

  it('is false when the signature does not meet the requirement', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failed = { code: 3, stdout: '', stderr: 'failed to satisfy' };
    await expect(verifyMacSignature(deps(signedBuild, [failed]))).resolves.toBe(false);
  });

  it('is false when the signer is another team', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const other = developerIdDisplay.replaceAll(TEAM, 'ZZZZZ99999');
    const d = deps(signedBuild, [ok, { code: 0, stdout: '', stderr: other }]);
    await expect(verifyMacSignature(d)).resolves.toBe(false);
  });

  it('is false, not an error, when codesign cannot run', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(verifyMacSignature(deps(signedBuild, []))).resolves.toBe(false);
    const unreadable: MacSignatureDeps = {
      readPackageJson: async () => {
        throw new Error('ENOENT');
      },
      execPath: EXEC,
      run: async () => ok,
    };
    await expect(verifyMacSignature(unreadable)).resolves.toBe(false);
  });
});
