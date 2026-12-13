import { existsSync } from 'node:fs';
import type { MainRegistry } from '@boafodesk/contracts';

export const FLATPAK_TERMINAL_ERROR =
  'Local terminals are not available in the Flatpak build of Boafodesk. Open an SSH tab to work in a shell.';

/** Flatpak sets FLATPAK_ID for the app and mounts /.flatpak-info in every sandbox. */
export function isFlatpak(
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean = existsSync,
): boolean {
  return Boolean(env['FLATPAK_ID']) || exists('/.flatpak-info');
}

/**
 * The Flatpak sandbox cannot start host shells, so no pty host runs there. Spawning fails
 * with an error the terminal tab shows, which also covers tabs restored from a session.
 */
export function registerFlatpakTerminal(registry: MainRegistry): void {
  registry.handle('pty:spawn', () => {
    throw new Error(FLATPAK_TERMINAL_ERROR);
  });
  registry.handle('pty:shells', () => []);
  registry.handle('pty:attach', () => null);
  registry.handle('pty:write', () => {
    throw new Error('Unknown terminal session');
  });
  registry.handle('pty:resize', () => {
    throw new Error('Unknown terminal session');
  });
  registry.handle('pty:foreground', () => {
    throw new Error('Unknown terminal session');
  });
  registry.handle('pty:cwd', () => {
    throw new Error('Unknown terminal session');
  });
  registry.handle('pty:kill', () => undefined);
}
