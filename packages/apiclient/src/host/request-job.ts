import {
  API_RESPONSE_INLINE_MAX_BYTES,
  API_RESPONSE_MAX_BYTES,
  type ApiResponseBody,
  type ApiResponseSummary,
} from '@boafodesk/contracts';
import type { ResolvedRequest, SpoolTarget } from '../shared/api-host-protocol';
import { AbortScope } from './abort-scope';
import { ApiFailure } from './errors';
import { checkRequestHeaders, checkResponseHeaders, contentLengthOf, headerValue } from './headers';
import { bodyKindOf, decodeText, looksLikeText, type BodyKind } from './body';
import { nextHop, parseHttpUrl, REDIRECT_STATUSES, type Hop } from './redirect';
import type { OpenSpool, SpoolFile } from './spool';
import type { Clock, Transport, TransportResponse } from './transport';

/** Progress events go out at most this often. */
export const PROGRESS_INTERVAL_MS = 100;

export interface RequestDeps {
  transport: Transport;
  openSpool: OpenSpool;
  clock: Clock;
}

export type ProgressListener = (receivedBytes: number, contentLength: number | null) => void;

/**
 * Sends one resolved request, follows its redirects and reads the body.
 * Rejects with ApiFailure. cancel aborts it with cancelled.
 */
export async function runRequest(
  request: ResolvedRequest,
  spool: SpoolTarget,
  deps: RequestDeps,
  cancel: AbortSignal,
  onProgress: ProgressListener,
): Promise<ApiResponseSummary> {
  const scope = new AbortScope(cancel, deps.clock);
  const started = deps.clock.now();
  let hop: Hop = {
    method: request.method,
    url: request.url,
    headers: request.headers,
    body: request.body,
  };
  let response: TransportResponse | null = null;
  /** Holds the spool file once the body needs one. */
  const sink: { file: SpoolFile | null } = { file: null };
  try {
    checkRequestHeaders(request.headers);
    parseHttpUrl(hop.url);
    const redirects: ApiResponseSummary['redirects'] = [];
    for (;;) {
      scope.touch();
      response = await scope.send(deps.transport, {
        method: hop.method,
        url: hop.url,
        headers: hop.headers.map((header) => [header.name, header.value] as const),
        body: hop.body,
      });
      scope.touch();
      checkResponseHeaders(response.headers);
      const location = headerValue(response.headers, 'location');
      if (!REDIRECT_STATUSES.has(response.status) || location === null) break;
      response.discard();
      const next = nextHop(
        hop,
        response.status,
        location,
        redirects.length,
        request.allowRedirectTo,
      );
      redirects.push({ status: response.status, url: hop.url });
      hop = next;
      response = null;
    }

    const headers = checkResponseHeaders(response.headers);
    const contentType = headerValue(response.headers, 'content-type');
    const contentLength = contentLengthOf(response.headers);
    let kind: BodyKind = bodyKindOf(contentType);
    let buffered: Uint8Array[] = [];
    let bufferedBytes = 0;
    let received = 0;
    let lastProgress = Number.NEGATIVE_INFINITY;

    const startSpool = async (): Promise<void> => {
      const opened = await onDisk(deps.openSpool(spool.path));
      sink.file = opened;
      for (const chunk of buffered) await onDisk(opened.write(chunk));
      buffered = [];
    };

    // Disk writes are not raced against cancel: a cancel waits for the write
    // in progress, so the partial file is always known and removed.
    const iterator = response.body[Symbol.asyncIterator]();
    for (;;) {
      const step = await scope.race(iterator.next());
      if (step.done) break;
      scope.touch();
      const chunk = step.value;
      received += chunk.length;
      if (received > API_RESPONSE_MAX_BYTES) {
        throw new ApiFailure({ code: 'too-large', what: 'body', limit: API_RESPONSE_MAX_BYTES });
      }
      if (sink.file !== null) {
        await onDisk(sink.file.write(chunk));
      } else if (kind === 'binary') {
        buffered.push(chunk);
        await startSpool();
      } else {
        buffered.push(chunk);
        bufferedBytes += chunk.length;
        if (bufferedBytes > API_RESPONSE_INLINE_MAX_BYTES) {
          if (kind === 'unknown') kind = looksLikeText(concat(buffered)) ? 'text' : 'binary';
          await startSpool();
        }
      }
      const now = deps.clock.now();
      if (now - lastProgress >= PROGRESS_INTERVAL_MS) {
        lastProgress = now;
        onProgress(received, contentLength);
      }
    }

    if (received > 0 && sink.file === null && kind === 'unknown') {
      if (!looksLikeText(concat(buffered))) {
        kind = 'binary';
        await startSpool();
      }
    }
    let body: ApiResponseBody;
    if (received === 0) {
      body = { kind: 'empty' };
    } else if (sink.file !== null) {
      await onDisk(sink.file.close());
      body = {
        kind: kind === 'binary' ? 'binary' : 'spooled',
        bytes: received,
        spoolId: spool.spoolId,
      };
    } else {
      body = { kind: 'text', text: decodeText(concat(buffered), contentType) };
    }

    return {
      status: response.status,
      statusText: response.statusText.slice(0, 256),
      headers,
      finalUrl: hop.url,
      redirects,
      contentType: contentType === null ? null : contentType.slice(0, 1024),
      decodedBytes: received,
      contentLength,
      timeMs: Math.max(0, deps.clock.now() - started),
      body,
    };
  } catch (error) {
    const failure = scope.failure(error, hop.url);
    scope.abort(failure.error);
    response?.discard();
    if (sink.file !== null) {
      await sink.file.remove().catch((removeError: unknown) => {
        console.error(
          'api-host: could not remove a partial spool file:',
          removeError instanceof Error ? removeError.name : 'unknown error',
        );
      });
    }
    throw failure;
  } finally {
    scope.dispose();
  }
}

/**
 * File system errors name the spool path, so they become a fixed message
 * before they can reach the tab.
 */
async function onDisk<T>(operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch {
    throw new ApiFailure({
      code: 'network',
      message: 'Could not write the response body to a file',
    });
  }
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0] as Uint8Array;
  return Buffer.concat(chunks);
}
