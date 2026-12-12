import {
  API_SPEC_REF_DOCS_MAX,
  API_SPEC_REF_TOTAL_MAX_BYTES,
  API_SPEC_TEXT_MAX_BYTES,
  API_SPEC_TIMEOUT_MS,
  type ApiError,
  type ApiSpecResult,
} from '@boafodesk/contracts';
import { specHostEventSchema, type SpecHostRequest } from '../shared/spec-host-protocol';
import type { ApiHostLink, ClientTimers, HostProcess } from './api-host-client';

export type RefResult =
  { ok: true; text: string; finalUrl: string } | { ok: false; error: ApiError };

/** Answers remote $ref fetches for one spec job. */
export interface RefFetcher {
  fetch(url: string): Promise<RefResult>;
  cancelAll(): void;
}

/**
 * Fetches remote $ref documents through api-host for one job: only from the
 * allowed origins, at most API_SPEC_REF_DOCS_MAX documents and
 * API_SPEC_REF_TOTAL_MAX_BYTES in all, each at most API_SPEC_TEXT_MAX_BYTES.
 * api-host checks the allowed origins again on every redirect hop.
 */
export function createRefFetcher(
  host: () => ApiHostLink,
  allowedOrigins: readonly string[],
  newId: () => string,
): RefFetcher {
  let documents = 0;
  let totalBytes = 0;
  const running = new Set<string>();
  return {
    async fetch(url) {
      let origin: string;
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error();
        origin = parsed.origin;
      } catch {
        return {
          ok: false,
          error: { code: 'invalid-url', message: 'A $ref is not an http or https URL.' },
        };
      }
      if (!allowedOrigins.includes(origin)) {
        return { ok: false, error: { code: 'spec-needs-consent', origins: [origin] } };
      }
      if (documents >= API_SPEC_REF_DOCS_MAX) {
        return {
          ok: false,
          error: { code: 'spec-too-large', what: 'documents', limit: API_SPEC_REF_DOCS_MAX },
        };
      }
      const left = API_SPEC_REF_TOTAL_MAX_BYTES - totalBytes;
      if (left <= 0) {
        return {
          ok: false,
          error: { code: 'spec-too-large', what: 'total', limit: API_SPEC_REF_TOTAL_MAX_BYTES },
        };
      }
      documents += 1;
      const fetchId = newId();
      running.add(fetchId);
      const maxBytes = Math.min(API_SPEC_TEXT_MAX_BYTES, left);
      const outcome = await host().fetch(fetchId, url, allowedOrigins, maxBytes);
      running.delete(fetchId);
      if (!outcome.ok) {
        // A document cut short by the total budget reports the total cap.
        if (
          outcome.error.code === 'spec-too-large' &&
          outcome.error.what === 'document' &&
          maxBytes < API_SPEC_TEXT_MAX_BYTES
        ) {
          return {
            ok: false,
            error: { code: 'spec-too-large', what: 'total', limit: API_SPEC_REF_TOTAL_MAX_BYTES },
          };
        }
        return { ok: false, error: outcome.error };
      }
      totalBytes += Buffer.byteLength(outcome.text, 'utf8');
      return { ok: true, text: outcome.text, finalUrl: outcome.finalUrl };
    },
    cancelAll() {
      for (const fetchId of running) host().cancelFetch(fetchId);
      running.clear();
    },
  };
}

export interface SpecJobDeps {
  fork(): HostProcess<SpecHostRequest>;
  readonly timers: ClientTimers;
  readonly refs: RefFetcher;
}

export interface SpecJob {
  readonly result: Promise<ApiSpecResult>;
  /** Ends the job at once, e.g. when the app quits. */
  kill(): void;
}

/**
 * Runs one parse in a new api-spec-host process. The process is killed when
 * the job ends, and after API_SPEC_TIMEOUT_MS with spec-timeout.
 */
export function runSpecJob(
  deps: SpecJobDeps,
  jobId: string,
  text: string,
  baseUrl: string | null,
  allowedOrigins: readonly string[],
): SpecJob {
  let settle: (result: ApiSpecResult) => void = () => undefined;
  const result = new Promise<ApiSpecResult>((resolve) => {
    settle = resolve;
  });
  let done = false;
  let child: HostProcess<SpecHostRequest> | null = null;
  let timer: unknown = null;

  const finish = (outcome: ApiSpecResult): void => {
    if (done) return;
    done = true;
    if (timer !== null) deps.timers.clear(timer);
    deps.refs.cancelAll();
    child?.kill();
    settle(outcome);
  };
  const fail = (error: ApiError): void => finish({ ok: false, error });

  try {
    child = deps.fork();
  } catch (error) {
    console.error('apiclient: api-spec-host did not start');
    fail({
      code: 'parse-error',
      message:
        `The spec process did not start: ${error instanceof Error ? error.message : String(error)}`.slice(
          0,
          1024,
        ),
      line: null,
    });
    return { result, kill: () => undefined };
  }
  const spawned = child;
  spawned.onExit(() => {
    child = null;
    fail({ code: 'parse-error', message: 'The spec process stopped unexpectedly.', line: null });
  });
  spawned.onMessage((message) => {
    if (done) return;
    const parsed = specHostEventSchema.safeParse(message);
    if (!parsed.success) {
      console.error('apiclient: api-spec-host sent a malformed message');
      fail({
        code: 'parse-error',
        message: 'The spec process sent a malformed answer.',
        line: null,
      });
      return;
    }
    const event = parsed.data;
    if (event.jobId !== jobId) return;
    if (event.type === 'done') finish({ ok: true, spec: event.spec });
    else if (event.type === 'failed') fail(event.error);
    else {
      void deps.refs.fetch(event.url).then((refResult) => {
        if (!done)
          spawned.postMessage({ type: 'fetch:result', fetchId: event.fetchId, result: refResult });
      });
    }
  });
  timer = deps.timers.set(() => {
    timer = null;
    fail({ code: 'spec-timeout', afterMs: API_SPEC_TIMEOUT_MS });
  }, API_SPEC_TIMEOUT_MS);
  spawned.postMessage({ type: 'parse', jobId, text, baseUrl, allowedOrigins: [...allowedOrigins] });
  return {
    result,
    kill: () => fail({ code: 'parse-error', message: 'The app is closing.', line: null }),
  };
}
