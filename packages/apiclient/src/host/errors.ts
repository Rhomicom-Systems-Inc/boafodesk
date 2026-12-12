import type { ApiError } from '@boafodesk/contracts';

/** A failure that ends a request or fetch with a contract error. */
export class ApiFailure extends Error {
  constructor(readonly error: ApiError) {
    super(error.code);
    this.name = 'ApiFailure';
  }
}

const MESSAGE_MAX = 1024;

/**
 * Removes the query string and fragment from every URL in a message, so
 * error text never carries query parameters, and cuts it to the contract's
 * length.
 */
export function stripQueries(message: string): string {
  const cleaned = message.replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s?#"'<>]*)[?#][^\s"'<>]*/gi, '$1');
  return cleaned.length > MESSAGE_MAX ? cleaned.slice(0, MESSAGE_MAX) : cleaned;
}

/**
 * Maps a transport error to a contract error. Chromium's errors look like
 * "net::ERR_CERT_AUTHORITY_INVALID". url is the URL being fetched when it
 * failed; only its host name is reported.
 */
export function mapTransportError(error: unknown, url: string): ApiError {
  if (error instanceof ApiFailure) return error.error;
  const raw = error instanceof Error ? error.message : String(error);
  const message = stripQueries(raw);
  if (/net::ERR_CERT_|ERR_SSL_|CERT_|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(raw)) {
    return { code: 'cert-invalid', hostname: hostnameOf(url), reason: message, certificate: null };
  }
  if (/net::ERR_INVALID_URL|net::ERR_UNKNOWN_URL_SCHEME|net::ERR_DISALLOWED_URL_SCHEME/.test(raw)) {
    return { code: 'invalid-url', message };
  }
  return { code: 'network', message: message || 'Network error' };
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.slice(0, 255);
  } catch {
    return '';
  }
}
