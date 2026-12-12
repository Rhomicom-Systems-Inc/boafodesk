import {
  API_FORBIDDEN_HEADERS,
  API_RESPONSE_HEADER_COUNT_MAX,
  API_RESPONSE_HEADERS_MAX_BYTES,
  type ApiHeader,
} from '@boafodesk/contracts';
import type { ResolvedHeader } from '../shared/api-host-protocol';
import { ApiFailure } from './errors';

const FORBIDDEN = new Set<string>(API_FORBIDDEN_HEADERS);

/** RFC 9110 token characters, the only ones a header name may use. */
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const CONTROL = /[\r\n\0]/;

/**
 * Refuses headers Electron's net will not send and names or values with CR,
 * LF or NUL. Main checks the same before sending; this is the second check.
 */
export function checkRequestHeaders(headers: readonly ResolvedHeader[]): void {
  for (const header of headers) {
    if (FORBIDDEN.has(header.name.toLowerCase())) {
      throw new ApiFailure({ code: 'forbidden-header', name: header.name, reason: 'forbidden' });
    }
    if (!TOKEN.test(header.name) || CONTROL.test(header.value)) {
      throw new ApiFailure({ code: 'forbidden-header', name: header.name, reason: 'invalid' });
    }
  }
}

/** Headers that never leave the origin they were meant for. */
const ORIGIN_BOUND = new Set(['authorization', 'cookie', 'proxy-authorization']);

/**
 * The headers to keep when a redirect moves to another origin: everything
 * except credentials and every header whose value came from a secret.
 */
export function dropOnOriginChange(headers: readonly ResolvedHeader[]): ResolvedHeader[] {
  return headers.filter((header) => !header.secret && !ORIGIN_BOUND.has(header.name.toLowerCase()));
}

/** Headers that describe a body, dropped when a redirect turns the request into a GET. */
const BODY_HEADERS = new Set([
  'content-type',
  'content-encoding',
  'content-language',
  'content-location',
]);

export function dropBodyHeaders(headers: readonly ResolvedHeader[]): ResolvedHeader[] {
  return headers.filter((header) => !BODY_HEADERS.has(header.name.toLowerCase()));
}

/** Fails with too-large when a response has too many headers or too many header bytes. */
export function checkResponseHeaders(
  headers: ReadonlyArray<readonly [string, string]>,
): ApiHeader[] {
  if (headers.length > API_RESPONSE_HEADER_COUNT_MAX) {
    throw new ApiFailure({
      code: 'too-large',
      what: 'headers',
      limit: API_RESPONSE_HEADER_COUNT_MAX,
    });
  }
  let bytes = 0;
  for (const [name, value] of headers) {
    bytes += Buffer.byteLength(name) + Buffer.byteLength(value);
  }
  if (bytes > API_RESPONSE_HEADERS_MAX_BYTES) {
    throw new ApiFailure({
      code: 'too-large',
      what: 'headers',
      limit: API_RESPONSE_HEADERS_MAX_BYTES,
    });
  }
  return headers.map(([name, value]) => ({ name, value }));
}

/** First value of a response header, matched without regard to case. */
export function headerValue(
  headers: ReadonlyArray<readonly [string, string]>,
  name: string,
): string | null {
  const wanted = name.toLowerCase();
  for (const [key, value] of headers) {
    if (key.toLowerCase() === wanted) return value;
  }
  return null;
}

/** The Content-Length header as a number, or null when absent or not a plain integer. */
export function contentLengthOf(headers: ReadonlyArray<readonly [string, string]>): number | null {
  const value = headerValue(headers, 'content-length');
  if (value === null || !/^\s*\d{1,15}\s*$/.test(value)) return null;
  return Number(value.trim());
}
