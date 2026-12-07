import { join, resolve, sep } from 'node:path';

/**
 * The built test page is served from `kd-speed://runner/` instead of file://.
 * Chromium hides the detailed resource timing of cross-origin requests from
 * file:// pages, even when the server sends Timing-Allow-Origin, and
 * Cloudflare's library measures with those timings. A standard, secure scheme
 * gives the page a real origin. Only the test page's own session answers it.
 */
export const RUNNER_SCHEME = 'kd-speed';
export const RUNNER_HOST = 'runner';
export const RUNNER_ORIGIN = `${RUNNER_SCHEME}://${RUNNER_HOST}`;

/**
 * Must be part of the app's one protocol.registerSchemesAsPrivileged call,
 * before the app is ready: a second call replaces the first.
 */
export const RUNNER_SCHEME_PRIVILEGES = {
  scheme: RUNNER_SCHEME,
  privileges: { standard: true, secure: true },
} as const;

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * The file a `kd-speed://runner/...` URL names inside `rootDir`, or null when
 * the URL is not one or points outside the directory.
 */
export function runnerAssetPath(rootDir: string, rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== `${RUNNER_SCHEME}:` || url.host !== RUNNER_HOST) return null;
  let relative: string;
  try {
    relative = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (relative.includes('\0') || relative.includes('\\')) return null;
  const root = resolve(rootDir);
  const target = resolve(join(root, relative));
  const prefix = root.endsWith(sep) ? root : root + sep;
  if (!samePath(target.slice(0, prefix.length), prefix)) return null;
  return target;
}

/** The URL the page is loaded from, for a built page file name. */
export function runnerPageUrl(fileName: string): string {
  return `${RUNNER_ORIGIN}/${encodeURIComponent(fileName)}`;
}
