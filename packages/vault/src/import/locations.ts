import { posix, win32 } from 'node:path';
import type { ImportSource } from '@boafodesk/contracts';

export interface Environment {
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  home: string;
}

/** Where a format keeps its data on this OS. "registry" is PuTTY's Windows key. */
export type SourceLocation = { kind: 'path'; path: string } | { kind: 'registry' };

/** Places to look, best first. Takes the OS as input so tests run anywhere. */
export function defaultLocations(source: ImportSource, where: Environment): SourceLocation[] {
  const { platform, env, home } = where;
  const win = platform === 'win32';
  const join = win ? win32.join : posix.join;
  const appData = env.APPDATA ?? join(home, 'AppData', 'Roaming');
  const xdgConfig = platform === 'linux' && env.XDG_CONFIG_HOME ? env.XDG_CONFIG_HOME : null;
  const paths: string[] = [];

  switch (source) {
    case 'filezilla':
      if (win) paths.push(join(appData, 'FileZilla', 'sitemanager.xml'));
      else {
        if (xdgConfig) paths.push(join(xdgConfig, 'filezilla', 'sitemanager.xml'));
        paths.push(join(home, '.config', 'filezilla', 'sitemanager.xml'));
      }
      break;
    case 'putty':
      if (win) return [{ kind: 'registry' }];
      paths.push(join(home, '.putty', 'sessions'));
      break;
    case 'mobaxterm':
      if (win) {
        paths.push(join(appData, 'MobaXterm', 'MobaXterm.ini'));
        paths.push(join(home, 'Documents', 'MobaXterm', 'MobaXterm.ini'));
      }
      break;
    case 'tabby':
      if (win) paths.push(join(appData, 'tabby', 'config.yaml'));
      else if (platform === 'darwin') {
        paths.push(join(home, 'Library', 'Application Support', 'tabby', 'config.yaml'));
      } else {
        if (xdgConfig) paths.push(join(xdgConfig, 'tabby', 'config.yaml'));
        paths.push(join(home, '.config', 'tabby', 'config.yaml'));
      }
      break;
  }
  return [...new Set(paths)].map((path) => ({ kind: 'path', path }));
}
