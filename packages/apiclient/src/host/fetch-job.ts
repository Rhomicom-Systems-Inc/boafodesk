import { API_REDIRECT_MAX } from '@boafodesk/contracts';
import { AbortScope } from './abort-scope';
import { decodeText } from './body';
import { ApiFailure } from './errors';
import { checkResponseHeaders, contentLengthOf, headerValue } from './headers';
import { parseHttpUrl, REDIRECT_STATUSES } from './redirect';
import type { Clock, Transport, TransportResponse } from './transport';

export interface FetchDeps {
  transport: Transport;
  clock: Clock;
}

export interface FetchResult {
  text: string;
  finalUrl: string;
  contentType: string | null;
}

const ACCEPT = 'application/json, application/yaml, text/yaml, text/plain;q=0.9, */*;q=0.8';

/**
 * Fetches a spec document as text: GET, no credentials, no headers of the
 * user's. Redirects are followed here, and every URL on the way, the first
 * one included, must have its origin in allowedOrigins, else the fetch fails
 * with spec-needs-consent naming that origin. Fails with spec-too-large past
 * maxBytes decoded bytes.
 */
export async function runFetch(
  url: string,
  allowedOrigins: readonly string[],
  maxBytes: number,
  deps: FetchDeps,
  cancel: AbortSignal,
): Promise<FetchResult> {
  const scope = new AbortScope(cancel, deps.clock);
  let current = url;
  let response: TransportResponse | null = null;
  try {
    checkOrigin(parseHttpUrl(current), allowedOrigins);
    let followed = 0;
    for (;;) {
      scope.touch();
      response = await scope.send(deps.transport, {
        method: 'GET',
        url: current,
        headers: [['Accept', ACCEPT]],
        body: null,
      });
      scope.touch();
      checkResponseHeaders(response.headers);
      const location = headerValue(response.headers, 'location');
      if (!REDIRECT_STATUSES.has(response.status) || location === null) break;
      response.discard();
      response = null;
      if (followed >= API_REDIRECT_MAX) {
        throw new ApiFailure({ code: 'too-many-redirects', limit: API_REDIRECT_MAX });
      }
      followed += 1;
      const next = parseHttpUrl(location, current);
      checkOrigin(next, allowedOrigins);
      current = next.href;
    }

    if (response.status < 200 || response.status > 299) {
      throw new ApiFailure({
        code: 'network',
        message: `The server answered ${response.status} ${response.statusText}`
          .trim()
          .slice(0, 1024),
      });
    }
    const tooLarge = new ApiFailure({ code: 'spec-too-large', what: 'document', limit: maxBytes });
    const contentLength = contentLengthOf(response.headers);
    if (contentLength !== null && contentLength > maxBytes) throw tooLarge;

    const chunks: Uint8Array[] = [];
    let received = 0;
    const iterator = response.body[Symbol.asyncIterator]();
    for (;;) {
      const step = await scope.race(iterator.next());
      if (step.done) break;
      scope.touch();
      received += step.value.length;
      if (received > maxBytes) throw tooLarge;
      chunks.push(step.value);
    }
    const contentType = headerValue(response.headers, 'content-type');
    return {
      text: decodeText(Buffer.concat(chunks), contentType),
      finalUrl: current,
      contentType: contentType === null ? null : contentType.slice(0, 1024),
    };
  } catch (error) {
    const failure = scope.failure(error, current);
    scope.abort(failure.error);
    response?.discard();
    throw failure;
  } finally {
    scope.dispose();
  }
}

function checkOrigin(url: URL, allowedOrigins: readonly string[]): void {
  if (!allowedOrigins.includes(url.origin)) {
    throw new ApiFailure({ code: 'spec-needs-consent', origins: [url.origin] });
  }
}
