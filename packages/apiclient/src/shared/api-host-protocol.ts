import { z } from 'zod';
import {
  API_REDIRECT_MAX,
  API_SPEC_REF_DOCS_MAX,
  API_SPEC_TEXT_MAX_BYTES,
  apiErrorSchema,
  apiMethodSchema,
  apiOriginSchema,
  apiRequestIdSchema,
  apiResponseSummarySchema,
  apiSpoolIdSchema,
} from '@boafodesk/contracts';

/**
 * Messages between main and the api-host utility process. Main forks
 * api-host with the in-memory session partition `api-client`, whose
 * certificate check main owns. Main resolves every variable and secret
 * before sending; api-host never sees a template and never reads the vault.
 * Both sides validate every message.
 *
 * api-host follows redirects itself (Electron's own redirect handling keeps
 * Authorization across origins): at most API_REDIRECT_MAX, http and https
 * only, and on any origin change (https to http included) it drops
 * Authorization, Cookie, Proxy-Authorization and every header marked
 * secret. A cross-origin hop that would send the body again (307 or 308,
 * or 301 or 302 with a method other than POST) stops with
 * redirect-needs-confirmation unless its origin is in allowRedirectTo.
 *
 * api-host never logs URLs, headers or bodies.
 */

const fetchId = z.string().min(1).max(128);

/** A header after substitution. secret: its value came from the vault, so it is dropped on an origin change. */
export const resolvedHeaderSchema = z.object({
  name: z.string().min(1).max(1024),
  value: z.string().max(65_536),
  secret: z.boolean(),
});
export type ResolvedHeader = z.infer<typeof resolvedHeaderSchema>;

export const resolvedRequestSchema = z.object({
  method: apiMethodSchema,
  /** Absolute http or https URL, path and query already encoded. */
  url: z.string().min(1).max(65_536),
  headers: z.array(resolvedHeaderSchema).max(400),
  /** UTF-8 body text, already encoded for its content type, or null for none. */
  body: z
    .string()
    .max(4 * 1024 * 1024)
    .nullable(),
  allowRedirectTo: z.array(apiOriginSchema).max(API_REDIRECT_MAX),
});
export type ResolvedRequest = z.infer<typeof resolvedRequestSchema>;

/**
 * Where api-host may write the body if it is binary or over
 * API_RESPONSE_INLINE_MAX_BYTES. Main picks a random name in its spool
 * folder (0700). api-host creates the file only when it needs it, with mode
 * 0600 and the exclusive flag, and never takes a name from the response.
 */
export const spoolTargetSchema = z.object({
  spoolId: apiSpoolIdSchema,
  path: z.string().min(1).max(4096),
});
export type SpoolTarget = z.infer<typeof spoolTargetSchema>;

export const apiHostRequestSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('request:start'),
    requestId: apiRequestIdSchema,
    request: resolvedRequestSchema,
    spool: spoolTargetSchema,
  }),
  z.object({ type: z.literal('request:cancel'), requestId: apiRequestIdSchema }),
  /**
   * Fetches a spec, or a document a spec's $ref points to, as text. No
   * credentials and no cookies. Every redirect hop must stay inside
   * allowedOrigins, else the fetch fails with spec-needs-consent naming the
   * new origin. Fails with spec-too-large past maxBytes.
   */
  z.object({
    type: z.literal('fetch:start'),
    fetchId,
    url: z.string().min(1).max(8192),
    allowedOrigins: z
      .array(apiOriginSchema)
      .min(1)
      .max(API_SPEC_REF_DOCS_MAX + 1),
    maxBytes: z.number().int().positive().max(API_SPEC_TEXT_MAX_BYTES),
  }),
  z.object({ type: z.literal('fetch:cancel'), fetchId }),
  z.object({ type: z.literal('shutdown') }),
]);
export type ApiHostRequest = z.infer<typeof apiHostRequestSchema>;

/**
 * What api-host reports. Responses and errors carry raw URLs and net error
 * strings: main redacts secrets from them before anything reaches a
 * renderer. A cert-invalid error has certificate null; main fills it in
 * from its own record of the failure.
 */
export const apiHostEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('request:progress'),
    requestId: apiRequestIdSchema,
    receivedBytes: z.number().int().nonnegative(),
    contentLength: z.number().int().nonnegative().nullable(),
  }),
  z.object({
    type: z.literal('request:done'),
    requestId: apiRequestIdSchema,
    response: apiResponseSummarySchema,
  }),
  z.object({
    type: z.literal('request:failed'),
    requestId: apiRequestIdSchema,
    error: apiErrorSchema,
  }),
  z.object({
    type: z.literal('fetch:done'),
    fetchId,
    text: z.string().max(API_SPEC_TEXT_MAX_BYTES),
    /** After redirects, so relative $refs resolve against it. */
    finalUrl: z.string().max(8192),
    contentType: z.string().max(1024).nullable(),
  }),
  z.object({ type: z.literal('fetch:failed'), fetchId, error: apiErrorSchema }),
]);
export type ApiHostEvent = z.infer<typeof apiHostEventSchema>;
