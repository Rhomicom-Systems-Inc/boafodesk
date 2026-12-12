import {
  API_SPEC_REF_DOCS_MAX,
  API_SPEC_REF_TOTAL_MAX_BYTES,
  type ApiError,
} from '@boafodesk/contracts';
import { ApiFailure, stripQueries } from '../host/errors';
import { parseSpecText } from './parse-text';
import { BASE_KEY, classifyRef, collectRefs } from './refs';
import type { Warnings } from './warnings';

export type FetchOutcome =
  { ok: true; text: string; finalUrl: string } | { ok: false; error: ApiError };

/** Asks main for a remote document. */
export type FetchDocument = (url: string) => Promise<FetchOutcome>;

/**
 * The spec and the remote documents its $refs pulled in, by key: BASE_KEY
 * or the spec's URL for the spec itself, the URL (without fragment) for
 * each remote document. A document that could not be fetched or parsed
 * maps to undefined.
 */
export interface SpecDocuments {
  baseKey: string;
  get(key: string): unknown;
  has(key: string): boolean;
  /** The URL a document ended up at after redirects, which its relative $refs resolve against. */
  finalKey(key: string): string;
}

/**
 * Finds every $ref in the spec and in the documents it pulls in. Local file
 * refs (file: and, for a spec from a file, relative ones) are refused with
 * a warning. Remote refs to allowed origins are fetched through main, one
 * at a time; refs to any other origin are collected, and the load fails
 * with spec-needs-consent naming them all once nothing more can be fetched.
 */
export async function loadDocuments(
  root: unknown,
  baseUrl: string | null,
  allowedOrigins: readonly string[],
  fetchDocument: FetchDocument,
  warnings: Warnings,
): Promise<SpecDocuments> {
  const baseKey = baseUrl === null ? BASE_KEY : withoutFragment(baseUrl);
  /** Documents by every URL they were reached by, before and after redirects. */
  const documents = new Map<string, { value: unknown; key: string }>([
    [baseKey, { value: root, key: baseKey }],
  ]);
  const queue: Array<{ key: string; value: unknown }> = [{ key: baseKey, value: root }];
  const needsConsent = new Set<string>();
  const refused = new Set<string>();
  let fetched = 0;
  let totalBytes = 0;

  for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
    for (const { ref, at } of collectRefs(item.value)) {
      const target = classifyRef(ref, item.key);
      if (target.kind === 'refused') {
        if (refused.has(ref)) continue;
        refused.add(ref);
        warnings.add(refusedMessage(ref, target.reason), at);
        continue;
      }
      if (target.kind === 'document' || documents.has(target.url)) continue;
      if (!allowedOrigins.includes(target.origin)) {
        needsConsent.add(target.origin);
        continue;
      }
      if (fetched >= API_SPEC_REF_DOCS_MAX) {
        throw new ApiFailure({
          code: 'spec-too-large',
          what: 'documents',
          limit: API_SPEC_REF_DOCS_MAX,
        });
      }
      fetched += 1;
      const outcome = await fetchDocument(target.url);
      if (!outcome.ok) {
        documents.set(target.url, { value: undefined, key: target.url });
        if (outcome.error.code === 'spec-needs-consent') {
          for (const origin of outcome.error.origins) needsConsent.add(origin);
        } else if (outcome.error.code === 'spec-too-large') {
          throw new ApiFailure(outcome.error);
        } else {
          warnings.add(`Could not fetch ${stripQueries(target.url)} (${outcome.error.code})`, at);
        }
        continue;
      }
      totalBytes += Buffer.byteLength(outcome.text, 'utf8');
      if (totalBytes > API_SPEC_REF_TOTAL_MAX_BYTES) {
        throw new ApiFailure({
          code: 'spec-too-large',
          what: 'total',
          limit: API_SPEC_REF_TOTAL_MAX_BYTES,
        });
      }
      let value: unknown;
      try {
        value = parseSpecText(outcome.text);
      } catch (error) {
        if (error instanceof ApiFailure && error.error.code === 'parse-error') {
          documents.set(target.url, { value: undefined, key: target.url });
          warnings.add(`Could not read ${stripQueries(target.url)}: ${error.error.message}`, at);
          continue;
        }
        throw error;
      }
      const finalKey = withoutFragment(outcome.finalUrl);
      const entry = { value, key: finalKey };
      documents.set(target.url, entry);
      // Relative refs inside resolve against where the document ended up.
      if (!documents.has(finalKey)) documents.set(finalKey, entry);
      queue.push({ key: finalKey, value });
    }
  }

  if (needsConsent.size > 0) {
    throw new ApiFailure({
      code: 'spec-needs-consent',
      origins: [...needsConsent].sort().slice(0, API_SPEC_REF_DOCS_MAX),
    });
  }
  return {
    baseKey,
    get: (key) => documents.get(key)?.value,
    has: (key) => documents.has(key),
    finalKey: (key) => documents.get(key)?.key ?? key,
  };
}

function refusedMessage(ref: string, reason: 'file' | 'scheme' | 'invalid'): string {
  const shown = stripQueries(ref).slice(0, 512);
  if (reason === 'file') return `Not followed: $ref to a local file, ${shown}`;
  if (reason === 'scheme') return `Not followed: $ref with an unsupported scheme, ${shown}`;
  return `Not followed: $ref that is not a valid URL, ${shown}`;
}

function withoutFragment(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.href;
  } catch {
    return url;
  }
}
