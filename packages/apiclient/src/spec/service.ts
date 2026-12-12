import { randomUUID } from 'node:crypto';
import { apiSpecViewSchema, type ApiError, type ApiSpecView } from '@boafodesk/contracts';
import { ApiFailure } from '../host/errors';
import type { SpecHostEvent, SpecHostRequest } from '../shared/spec-host-protocol';
import { loadDocuments, type FetchOutcome } from './loader';
import { parseSpecText } from './parse-text';
import { buildView, specFormat } from './view';
import { validateSpec } from './validate';
import { Warnings } from './warnings';

type ParseRequest = Extract<SpecHostRequest, { type: 'parse' }>;

/**
 * The api-spec-host side: parses a spec, pulls in its remote $refs through
 * main and posts the view model. It has no network and reads no files. Each
 * job keeps its state to itself, and nothing is kept once it ends.
 */
export class SpecHostService {
  /** Fetches waiting for main's answer, by fetch id. */
  private readonly waiting = new Map<string, (outcome: FetchOutcome) => void>();

  constructor(private readonly post: (event: SpecHostEvent) => void) {}

  handle(request: SpecHostRequest): void {
    if (request.type === 'parse') {
      void this.parse(request);
      return;
    }
    const resolve = this.waiting.get(request.fetchId);
    if (!resolve) return;
    this.waiting.delete(request.fetchId);
    resolve(request.result);
  }

  /** Runs one parse job and posts done or failed. */
  async parse(request: ParseRequest): Promise<void> {
    const { jobId } = request;
    const mine = new Set<string>();
    try {
      const spec = await this.run(request, (url) => {
        const fetchId = randomUUID();
        mine.add(fetchId);
        return new Promise<FetchOutcome>((resolve) => {
          this.waiting.set(fetchId, resolve);
          this.post({ type: 'fetch', jobId, fetchId, url });
        });
      });
      this.post({ type: 'done', jobId, spec });
    } catch (error) {
      this.post({ type: 'failed', jobId, error: toError(error) });
    } finally {
      for (const fetchId of mine) this.waiting.delete(fetchId);
    }
  }

  private async run(
    request: ParseRequest,
    fetch: (url: string) => Promise<FetchOutcome>,
  ): Promise<ApiSpecView> {
    const root = parseSpecText(request.text);
    const format = specFormat(root);
    if (format === null) {
      throw new ApiFailure({
        code: 'parse-error',
        message: 'Not a Swagger 2.0 or OpenAPI 3.0 or 3.1 document',
        line: null,
      });
    }
    const warnings = new Warnings();
    const documents = await loadDocuments(
      root,
      request.baseUrl,
      request.allowedOrigins,
      fetch,
      warnings,
    );
    validateSpec(root, warnings);
    const view = buildView(format, documents, request.baseUrl !== null, warnings);
    const spec: ApiSpecView = {
      ...view,
      warnings: warnings.list,
      truncated: view.truncated || warnings.truncated,
    };
    const checked = apiSpecViewSchema.safeParse(spec);
    if (!checked.success) {
      console.error(
        'api-spec-host: view model does not match the contract at',
        checked.error.issues[0]?.path.join('.') ?? '?',
      );
      throw new ApiFailure({
        code: 'parse-error',
        message: 'The spec could not be shown',
        line: null,
      });
    }
    return checked.data;
  }
}

function toError(error: unknown): ApiError {
  if (error instanceof ApiFailure) return error.error;
  console.error('api-spec-host: internal error:', error instanceof Error ? error.name : 'unknown');
  return { code: 'parse-error', message: 'The spec could not be read', line: null };
}
