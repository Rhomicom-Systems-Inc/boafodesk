import { readFile } from 'node:fs/promises';
import {
  linuxCounterReader,
  macCounterReader,
  windowsCounterReader,
  type CounterReader,
} from './counters';
import { execCommand, type CommandRunner } from './exec';
import { PowerShellProcess } from './powershell';
import { linuxProber, macProber, windowsProber, type NetworkProber } from './probe';

/** The OS-specific sources net-host uses. */
export interface NetHostPlatform {
  readonly counters: CounterReader;
  readonly prober: NetworkProber;
  dispose(): void;
}

/** Picks the sources for `platform`. Windows shares one PowerShell process between both. */
export function createPlatform(
  platform: NodeJS.Platform = process.platform,
  run: CommandRunner = execCommand,
): NetHostPlatform {
  if (platform === 'win32') {
    const shell = new PowerShellProcess();
    return {
      counters: windowsCounterReader(shell),
      prober: windowsProber(shell),
      dispose: () => shell.dispose(),
    };
  }
  if (platform === 'darwin') {
    return { counters: macCounterReader(run), prober: macProber(run), dispose: () => undefined };
  }
  return {
    counters: linuxCounterReader((path) => readFile(path, 'utf8')),
    prober: linuxProber(run),
    dispose: () => undefined,
  };
}
