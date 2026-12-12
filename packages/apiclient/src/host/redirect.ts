import { API_REDIRECT_MAX } from '@boafodesk/contracts';
import type { ResolvedHeader } from '../shared/api-host-protocol';
import { ApiFailure } from './errors';
import { dropBodyHeaders, dropOnOriginChange } from './headers';

/** Statuses that redirect when they carry a Location header. */
export const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface Hop {
  method: string;
  url: string;
  headers: ResolvedHeader[];
  body: string | null;
}

/**
 * Parses a URL and checks that it is http or https. Fails with invalid-url
 * otherwise. The message never carries the URL.
 */
export function parseHttpUrl(value: string, base?: string): URL {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw new ApiFailure({ code: 'invalid-url', message: 'Not a valid URL' });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ApiFailure({
      code: 'invalid-url',
      message: `Only http and https are allowed, not ${url.protocol.slice(0, 32)}`,
    });
  }
  return url;
}

/**
 * The request to send after a redirect, following the browser rules: 303
 * becomes GET (HEAD stays HEAD) without a body, 301 and 302 turn POST into
 * GET without a body, 307 and 308 keep the method and body.
 *
 * On a change of origin (scheme, host or port, so https to http counts) the
 * credentials and secret headers are dropped. A redirect that would send a
 * body to another origin fails with redirect-needs-confirmation unless that
 * origin is in allowRedirectTo.
 *
 * followed is the number of redirects already followed.
 */
export function nextHop(
  current: Hop,
  status: number,
  location: string,
  followed: number,
  allowRedirectTo: readonly string[],
): Hop {
  if (followed >= API_REDIRECT_MAX) {
    throw new ApiFailure({ code: 'too-many-redirects', limit: API_REDIRECT_MAX });
  }
  const from = new URL(current.url);
  const to = parseHttpUrl(location, current.url);

  let { method, body, headers } = current;
  const toGet =
    status === 303 ? method !== 'HEAD' : (status === 301 || status === 302) && method === 'POST';
  if (toGet || status === 303) {
    if (toGet) method = 'GET';
    body = null;
    headers = dropBodyHeaders(headers);
  }

  if (from.origin !== to.origin) {
    if (body !== null && !allowRedirectTo.includes(to.origin)) {
      throw new ApiFailure({
        code: 'redirect-needs-confirmation',
        status,
        fromOrigin: from.origin,
        toOrigin: to.origin,
      });
    }
    headers = dropOnOriginChange(headers);
  }
  return { method, url: to.href, headers, body };
}
