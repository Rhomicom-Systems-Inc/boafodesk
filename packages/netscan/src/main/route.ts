import { readFile } from 'node:fs/promises';
import { win32 } from 'node:path';
import { runCommand, windowsSystem32, type CommandRunner } from '../shared/command';
import {
  parseLinuxRoutes,
  parseMacRoute,
  parseWindowsRoute,
  type DefaultRoute,
  type InterfaceTable,
} from './subnets';

const TIMEOUT_MS = 2_000;
const UNKNOWN: DefaultRoute = { interfaceName: null, gateway: null };

export interface RouteDeps {
  readonly platform: NodeJS.Platform;
  readonly run?: CommandRunner;
  readonly readText?: (path: string) => Promise<string>;
}

/**
 * Finds the default route with one cheap OS call: /proc/net/route on Linux,
 * `route -n get default` on macOS, `route print` on Windows. Unknown on any
 * failure, because the caller then falls back to the first interface.
 */
export async function readDefaultRoute(
  table: InterfaceTable,
  deps: RouteDeps,
): Promise<DefaultRoute> {
  const run = deps.run ?? runCommand;
  const readText = deps.readText ?? ((path: string) => readFile(path, 'utf8'));
  try {
    if (deps.platform === 'linux') return parseLinuxRoutes(await readText('/proc/net/route'));
    if (deps.platform === 'darwin') {
      const output = await run('/sbin/route', ['-n', 'get', 'default'], { timeoutMs: TIMEOUT_MS });
      return output.code === 0 ? parseMacRoute(output.stdout) : UNKNOWN;
    }
    if (deps.platform === 'win32') {
      const output = await run(
        win32.join(windowsSystem32(), 'ROUTE.EXE'),
        ['print', '-4', '0.0.0.0'],
        { timeoutMs: TIMEOUT_MS },
      );
      return output.code === 0 ? parseWindowsRoute(output.stdout, table) : UNKNOWN;
    }
  } catch (error) {
    console.error(
      'netscan: reading the default route failed:',
      error instanceof Error ? error.message : error,
    );
  }
  return UNKNOWN;
}
