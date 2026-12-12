import { z } from 'zod';
import {
  API_SPEC_REF_DOCS_MAX,
  API_SPEC_TEXT_MAX_BYTES,
  apiErrorSchema,
  apiOriginSchema,
  apiSpecViewSchema,
} from '@boafodesk/contracts';

/**
 * Messages between main and an api-spec-host utility process. Main forks one
 * per parse job and kills it after API_SPEC_TIMEOUT_MS. Killing it never
 * touches requests in api-host.
 *
 * api-spec-host has no network and reads no files. It parses JSON or YAML
 * (YAML with an alias budget and a node budget), validates with
 * swagger-parser and builds the view model. For a remote $ref it asks main
 * with `fetch`; main checks the origin against the job's allowed origins and
 * the document caps, fetches through api-host and answers with
 * `fetch:result`. Local-file $refs, relative ones in a spec from a file
 * included, are never resolved.
 */

const jobId = z.string().min(1).max(128);
const fetchId = z.string().min(1).max(128);

export const specHostRequestSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('parse'),
    jobId,
    text: z.string().max(API_SPEC_TEXT_MAX_BYTES),
    /**
     * The URL the spec came from, after redirects, for resolving relative
     * remote $refs. Null for a spec from a file.
     */
    baseUrl: z.string().max(8192).nullable(),
    /** Origins the user allowed for this spec. A $ref anywhere else ends the job with spec-needs-consent. */
    allowedOrigins: z.array(apiOriginSchema).max(API_SPEC_REF_DOCS_MAX),
  }),
  z.object({
    type: z.literal('fetch:result'),
    fetchId,
    result: z.discriminatedUnion('ok', [
      z.object({
        ok: z.literal(true),
        text: z.string().max(API_SPEC_TEXT_MAX_BYTES),
        finalUrl: z.string().max(8192),
      }),
      z.object({ ok: z.literal(false), error: apiErrorSchema }),
    ]),
  }),
]);
export type SpecHostRequest = z.infer<typeof specHostRequestSchema>;

export const specHostEventSchema = z.discriminatedUnion('type', [
  /** Asks main for a remote $ref document. Main answers with fetch:result. */
  z.object({ type: z.literal('fetch'), jobId, fetchId, url: z.string().min(1).max(8192) }),
  z.object({ type: z.literal('done'), jobId, spec: apiSpecViewSchema }),
  z.object({ type: z.literal('failed'), jobId, error: apiErrorSchema }),
]);
export type SpecHostEvent = z.infer<typeof specHostEventSchema>;
