import { resolve } from 'node:path';

export const DESKTOP_DIR = resolve(__dirname, '..', '..');
export const SPIKE_PORT = Number(process.env['KD_UPDATER_PORT'] ?? 8765);

/** Where e2e/updater/build.mjs puts the packaged app for a version. */
export function releaseDir(version: string): string {
  return resolve(DESKTOP_DIR, 'release', 'updater-spike', version);
}
