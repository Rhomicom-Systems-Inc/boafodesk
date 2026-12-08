import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Decides whether the running macOS app may update itself in place. That needs two things:
 * - The build says it was signed with a Developer ID. electron-builder.ts writes
 *   `boafodeskBuild.macTeamId` into the packaged package.json only when signing secrets were set.
 * - codesign confirms that the app bundle on disk carries a valid Developer ID signature from
 *   that same Team ID. An ad-hoc or broken signature fails, so such builds keep the notice.
 */

const CODESIGN = '/usr/bin/codesign';
const CODESIGN_TIMEOUT_MS = 30_000;
const TEAM_ID_PATTERN = /^[A-Z0-9]{10}$/;

export interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface MacSignatureDeps {
  /** The packaged package.json, parsed. */
  readPackageJson(): Promise<unknown>;
  /** process.execPath of the running app. */
  readonly execPath: string;
  /** Runs a program without a shell. */
  run(file: string, args: readonly string[]): Promise<RunResult>;
}

/** The Team ID the build declared, or undefined for builds that were not Developer ID signed. */
export function declaredTeamId(packageJson: unknown): string | undefined {
  if (typeof packageJson !== 'object' || packageJson === null) return undefined;
  const info = (packageJson as { boafodeskBuild?: unknown }).boafodeskBuild;
  if (typeof info !== 'object' || info === null) return undefined;
  const teamId = (info as { macTeamId?: unknown }).macTeamId;
  return typeof teamId === 'string' && TEAM_ID_PATTERN.test(teamId) ? teamId : undefined;
}

/** The .app bundle that holds an executable at `<bundle>.app/Contents/MacOS/<name>`. */
export function appBundlePath(execPath: string): string | undefined {
  const match = /^(\/.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath);
  return match?.[1];
}

/** A code requirement that only a Developer ID Application certificate of this team meets. */
export function developerIdRequirement(teamId: string): string {
  if (!TEAM_ID_PATTERN.test(teamId)) throw new Error('Invalid Team ID');
  return (
    'anchor apple generic' +
    ' and certificate 1[field.1.2.840.113635.100.6.2.6] exists' +
    ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' +
    ` and certificate leaf[subject.OU] = "${teamId}"`
  );
}

export interface SignatureDetails {
  readonly teamId: string | undefined;
  /** The certificate chain, leaf first. */
  readonly authorities: readonly string[];
  readonly adhoc: boolean;
}

/** Parses `codesign --display --verbose=2`, which writes its report to stderr. */
export function parseCodesignDisplay(text: string): SignatureDetails {
  let teamId: string | undefined;
  const authorities: string[] = [];
  let adhoc = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('TeamIdentifier=')) {
      const value = line.slice('TeamIdentifier='.length);
      teamId = TEAM_ID_PATTERN.test(value) ? value : undefined;
    } else if (line.startsWith('Authority=')) {
      authorities.push(line.slice('Authority='.length));
    } else if (line.startsWith('Signature=adhoc') || /flags=\S*\(.*adhoc.*\)/.test(line)) {
      adhoc = true;
    }
  }
  return { teamId, authorities, adhoc };
}

/** True when the details show a Developer ID Application signature from `teamId`. */
export function isDeveloperIdOf(details: SignatureDetails, teamId: string): boolean {
  const leaf = details.authorities[0] ?? '';
  return (
    !details.adhoc &&
    details.teamId === teamId &&
    leaf.startsWith('Developer ID Application:') &&
    leaf.endsWith(`(${teamId})`)
  );
}

/** Never throws: any failure means "not signed", so the app falls back to the update notice. */
export async function verifyMacSignature(deps: MacSignatureDeps): Promise<boolean> {
  let teamId: string | undefined;
  try {
    teamId = declaredTeamId(await deps.readPackageJson());
  } catch (error) {
    console.error('[updater] Cannot read the build information:', error);
    return false;
  }
  if (!teamId) return false;
  const bundle = appBundlePath(deps.execPath);
  if (!bundle) {
    console.warn('[updater] The app does not run from an app bundle:', deps.execPath);
    return false;
  }
  try {
    const verify = await deps.run(CODESIGN, [
      '--verify',
      '--strict',
      `-R=${developerIdRequirement(teamId)}`,
      bundle,
    ]);
    if (verify.code !== 0) {
      console.warn('[updater] The app signature does not verify:', verify.stderr.trim());
      return false;
    }
    const display = await deps.run(CODESIGN, ['--display', '--verbose=2', bundle]);
    if (display.code !== 0) {
      console.warn('[updater] Cannot read the app signature:', display.stderr.trim());
      return false;
    }
    if (!isDeveloperIdOf(parseCodesignDisplay(display.stderr), teamId)) {
      console.warn('[updater] The app is not signed with the Developer ID of team', teamId);
      return false;
    }
    return true;
  } catch (error) {
    console.error('[updater] Cannot check the app signature:', error);
    return false;
  }
}

function runFile(file: string, args: readonly string[]): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { encoding: 'utf8', timeout: CODESIGN_TIMEOUT_MS, windowsHide: true },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== 'number') {
          reject(error);
          return;
        }
        resolve({ code: error ? Number(error.code) : 0, stdout, stderr });
      },
    );
  });
}

/** The real dependencies, for the packaged app whose resources live at `appPath`. */
export function macSignatureDeps(appPath: string): MacSignatureDeps {
  return {
    readPackageJson: async () =>
      JSON.parse(await readFile(join(appPath, 'package.json'), 'utf8')) as unknown,
    execPath: process.execPath,
    run: runFile,
  };
}
