import { z } from 'zod';

/**
 * Shapes for the API client (M5.7, packages/apiclient). Requests run in the
 * api-host utility process through Electron's net module. Specs are parsed in
 * a separate api-spec-host process, one per parse job. The renderer only ever
 * holds request templates: `{{name}}` variables and `{{secret:name}}`
 * references. Main resolves them, and main never sends a vault value to a
 * renderer (decision record 0026).
 */

/** Tab kind id of the spec reader. */
export const API_SPEC_TAB_KIND = 'api-spec';

/** Tab kind id of the request tab. */
export const API_REQUEST_TAB_KIND = 'api-request';

// ---- Limits (decision record 0026) ----

const KIB = 1024;
const MIB = 1024 * KIB;

/** Response bodies up to this many decoded bytes reach the tab as text. Larger ones go to a spool file. */
export const API_RESPONSE_INLINE_MAX_BYTES = 2 * MIB;
/** A response is aborted with too-large past this many decoded bytes. */
export const API_RESPONSE_MAX_BYTES = 1024 * MIB;
/** Most response headers kept. More fail the request with too-large. */
export const API_RESPONSE_HEADER_COUNT_MAX = 200;
/** Most bytes of response header names and values together. More fail the request with too-large. */
export const API_RESPONSE_HEADERS_MAX_BYTES = 256 * KIB;
/** Redirects followed before the request fails with too-many-redirects. */
export const API_REDIRECT_MAX = 10;
/** A request fails with timeout when no bytes arrive for this long. */
export const API_REQUEST_IDLE_TIMEOUT_MS = 60_000;
/** The tab pretty-prints JSON bodies only up to this many characters. */
export const API_JSON_FORMAT_MAX_CHARS = 1 * MIB;
/** Most requests kept in the in-memory history, for the whole app. */
export const API_HISTORY_MAX = 100;
/** Most host names main remembers the last failing certificate for. */
export const API_CERT_FAILURES_MAX = 64;
/** Largest request file read from a collection folder. */
export const API_REQUEST_FILE_MAX_BYTES = 1 * MIB;
/** Longest body text in a request template. */
export const API_BODY_TEXT_MAX_CHARS = 512 * KIB;
/** Largest spec text, from a file or a URL, and largest single document fetched for a remote $ref. */
export const API_SPEC_TEXT_MAX_BYTES = 10 * MIB;
/** Most remote documents one spec may pull in through $ref. */
export const API_SPEC_REF_DOCS_MAX = 50;
/** Most bytes of remote $ref documents for one spec, all documents together. */
export const API_SPEC_REF_TOTAL_MAX_BYTES = 25 * MIB;
/** api-spec-host is killed and the load fails with spec-timeout after this long. */
export const API_SPEC_TIMEOUT_MS = 20_000;
/** Most YAML aliases expanded while parsing one document. */
export const API_SPEC_YAML_MAX_ALIASES = 100;
/** Most YAML or JSON nodes in one parsed document. */
export const API_SPEC_MAX_NODES = 1_000_000;
/** Schemas in the view model are rendered this many levels deep, then marked truncated. */
export const API_SPEC_SCHEMA_DEPTH_MAX = 8;
/** Most operations in one view model. Further ones are dropped with a warning. */
export const API_SPEC_OPERATIONS_MAX = 5_000;
/** Most warnings in one view model. */
export const API_SPEC_WARNINGS_MAX = 200;

/**
 * Headers Electron's net refuses or sets itself. The tab rejects them before
 * sending, and main checks again.
 */
export const API_FORBIDDEN_HEADERS = [
  'host',
  'content-length',
  'keep-alive',
  'transfer-encoding',
  'proxy-authorization',
  'referer',
] as const;

// ---- Names and ids ----

/** A UUID main gives a collection when it is created. Stored in its manifest. */
export const apiCollectionIdSchema = z.uuid();

/** Id of an environment inside a collection's environments.json. */
export const apiEnvironmentIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Not an environment id');

/** A `{{name}}` variable or a `{{secret:name}}` reference. */
export const apiVariableNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/, 'Not a variable name');

/** Name of a secret in the vault, as a template refers to it. */
export const apiSecretNameSchema = apiVariableNameSchema;

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;

/**
 * File name of a request in a collection folder, without `.request.json`.
 * Lower case only, so two requests never differ by case alone, and never a
 * Windows reserved name.
 */
export const apiRequestSlugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,79}$/, 'Not a request file name')
  .refine((slug) => !WINDOWS_RESERVED.test(slug), 'Reserved file name');

export const apiRequestIdSchema = z.string().min(1).max(128);
export const apiSpoolIdSchema = z.string().min(1).max(128);

/** A URL origin: scheme, host and port, e.g. "https://api.example.com". http and https only. */
export const apiOriginSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
    } catch {
      return false;
    }
  }, 'Not an origin');

// ---- Request templates ----

export const apiMethodSchema = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
export type ApiMethod = z.infer<typeof apiMethodSchema>;

/** Template text: may hold `{{name}}` and `{{secret:name}}`. Main substitutes once, never recursively. */
const templateText = z.string().max(8192);

/** One query parameter, header or form field. Disabled rows are kept but not sent. */
export const apiKeyValueSchema = z.object({
  name: z.string().max(1024),
  value: templateText,
  enabled: z.boolean().default(true),
});
export type ApiKeyValue = z.infer<typeof apiKeyValueSchema>;

/** A path parameter. Fills `{name}` (single braces) in the URL's path, percent-encoded. */
export const apiPathParamSchema = z.object({
  name: z.string().min(1).max(256),
  value: templateText,
});
export type ApiPathParam = z.infer<typeof apiPathParamSchema>;

export const apiBodySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  /** Sent with Content-Type application/json unless a header sets another. */
  z.object({ kind: z.literal('json'), text: z.string().max(API_BODY_TEXT_MAX_CHARS) }),
  /** application/x-www-form-urlencoded. */
  z.object({ kind: z.literal('form'), fields: z.array(apiKeyValueSchema).max(200) }),
  z.object({
    kind: z.literal('raw'),
    text: z.string().max(API_BODY_TEXT_MAX_CHARS),
    contentType: z.string().max(256),
  }),
]);
export type ApiBody = z.infer<typeof apiBodySchema>;

/**
 * Sign-in for a request. Secret parts are vault names, never values: the tab
 * sends a value once with api:secret:set and keeps only the name.
 */
export const apiAuthSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({
    kind: z.literal('basic'),
    username: templateText,
    passwordSecret: apiSecretNameSchema,
  }),
  z.object({ kind: z.literal('bearer'), tokenSecret: apiSecretNameSchema }),
  z.object({
    kind: z.literal('apiKey'),
    /** Header or query parameter name, e.g. "X-API-Key". */
    name: z.string().min(1).max(256),
    in: z.enum(['header', 'query']),
    valueSecret: apiSecretNameSchema,
  }),
]);
export type ApiAuth = z.infer<typeof apiAuthSchema>;

/** A request as the tab edits it and a collection file stores it. Version 1. */
export const apiRequestTemplateSchema = z.object({
  version: z.literal(1),
  name: z.string().min(1).max(256),
  method: apiMethodSchema,
  url: templateText,
  pathParams: z.array(apiPathParamSchema).max(100).default([]),
  params: z.array(apiKeyValueSchema).max(200).default([]),
  headers: z.array(apiKeyValueSchema).max(200).default([]),
  body: apiBodySchema.default({ kind: 'none' }),
  auth: apiAuthSchema.default({ kind: 'none' }),
});
export type ApiRequestTemplate = z.infer<typeof apiRequestTemplateSchema>;

/**
 * Where a request's variables and secrets come from. collection: the
 * collection's environment (null for none), then the collection-wide
 * secrets. scratch: a request outside a collection, with secrets of its own
 * that main deletes when the tab closes.
 *
 * For api:secret:* the same shape names where a secret is stored. Vault keys:
 * `api:<collectionId>:env:<environmentId>:<name>`,
 * `api:<collectionId>:collection:<name>` (environmentId null) and
 * `api:scratch:<tabId>:<name>`.
 */
export const apiScopeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('collection'),
    collectionId: apiCollectionIdSchema,
    environmentId: apiEnvironmentIdSchema.nullable(),
  }),
  z.object({ kind: z.literal('scratch'), tabId: z.string().min(1).max(128) }),
]);
export type ApiScope = z.infer<typeof apiScopeSchema>;

// ---- Collections and environments ----

/** Name of the manifest file in a collection folder. */
export const API_COLLECTION_MANIFEST = 'boafodesk-collection.json';
/** Name of the environments file in a collection folder. */
export const API_ENVIRONMENTS_FILE = 'environments.json';
/** Suffix of request files in a collection folder: `<slug>.request.json`. */
export const API_REQUEST_FILE_SUFFIX = '.request.json';

/** The manifest, `boafodesk-collection.json`. */
export const apiCollectionManifestSchema = z.object({
  version: z.literal(1),
  id: apiCollectionIdSchema,
  name: z.string().min(1).max(256),
});
export type ApiCollectionManifest = z.infer<typeof apiCollectionManifestSchema>;

/** A request file, `<slug>.request.json`. */
export const apiRequestFileSchema = apiRequestTemplateSchema;
export type ApiRequestFile = ApiRequestTemplate;

export const apiEnvironmentSchema = z.object({
  id: apiEnvironmentIdSchema,
  name: z.string().min(1).max(128),
  /** Plain variables, stored in the file as typed. */
  variables: z
    .array(z.object({ name: apiVariableNameSchema, value: z.string().max(8192) }))
    .max(500),
  /** Names of secret variables. Their values are in the vault only. */
  secrets: z.array(apiSecretNameSchema).max(500),
});
export type ApiEnvironment = z.infer<typeof apiEnvironmentSchema>;

/** The environments file, `environments.json`. */
export const apiEnvironmentsFileSchema = z.object({
  version: z.literal(1),
  environments: z.array(apiEnvironmentSchema).max(100),
});
export type ApiEnvironmentsFile = z.infer<typeof apiEnvironmentsFileSchema>;

/** A collection main knows about: one the user created or opened. */
export const apiCollectionSummarySchema = z.object({
  id: apiCollectionIdSchema,
  name: z.string().min(1).max(256),
  path: z.string().min(1).max(4096),
  /** False when the folder or its manifest can no longer be read. */
  available: z.boolean(),
});
export type ApiCollectionSummary = z.infer<typeof apiCollectionSummarySchema>;

export const apiRequestEntrySchema = z.object({
  slug: apiRequestSlugSchema,
  name: z.string().min(1).max(256),
  method: apiMethodSchema,
});
export type ApiRequestEntry = z.infer<typeof apiRequestEntrySchema>;

export const apiCollectionSchema = apiCollectionSummarySchema.extend({
  requests: z.array(apiRequestEntrySchema).max(10_000),
  /** Files that did not parse or were refused (too large, a link out of the folder). Safe to show. */
  skipped: z
    .array(z.object({ file: z.string().max(1024), reason: z.string().max(512) }))
    .max(10_000),
});
export type ApiCollection = z.infer<typeof apiCollectionSchema>;

/** A value that looks like a token, found by the scan on save, in session state or in history. */
export const apiTokenFindingSchema = z.object({
  where: z.enum(['url', 'pathParam', 'param', 'header', 'body', 'formField', 'variable']),
  /** Row name (header, parameter, field or variable), or null for the URL and body text. */
  name: z.string().max(1024).nullable(),
  reason: z.enum(['bearer', 'basic', 'jwt', 'key-prefix', 'high-entropy', 'url-userinfo']),
});
export type ApiTokenFinding = z.infer<typeof apiTokenFindingSchema>;

/** A vault secret's name and the origins it may be sent to. Never its value. */
export const apiSecretInfoSchema = z.object({
  name: apiSecretNameSchema,
  origins: z.array(apiOriginSchema).max(100),
});
export type ApiSecretInfo = z.infer<typeof apiSecretInfoSchema>;

// ---- Responses ----

export const apiHeaderSchema = z.object({
  name: z.string().max(API_RESPONSE_HEADERS_MAX_BYTES),
  value: z.string().max(API_RESPONSE_HEADERS_MAX_BYTES),
});
export type ApiHeader = z.infer<typeof apiHeaderSchema>;

export const apiResponseBodySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('empty') }),
  /** Decoded text of a textual body up to API_RESPONSE_INLINE_MAX_BYTES. HTML is shown as text only. */
  z.object({ kind: z.literal('text'), text: z.string().max(API_RESPONSE_INLINE_MAX_BYTES) }),
  /** A body that is not text, of any size. The tab shows a notice and offers Save as. */
  z.object({
    kind: z.literal('binary'),
    bytes: z.number().int().nonnegative(),
    spoolId: apiSpoolIdSchema,
  }),
  /** Text over API_RESPONSE_INLINE_MAX_BYTES, written to a spool file. Save as only. */
  z.object({
    kind: z.literal('spooled'),
    bytes: z.number().int().nonnegative(),
    spoolId: apiSpoolIdSchema,
  }),
]);
export type ApiResponseBody = z.infer<typeof apiResponseBodySchema>;

export const apiResponseSummarySchema = z.object({
  status: z.number().int().min(100).max(999),
  statusText: z.string().max(256),
  headers: z.array(apiHeaderSchema).max(API_RESPONSE_HEADER_COUNT_MAX),
  /** Where the request ended up after redirects. Main redacts secrets from it. */
  finalUrl: z.string().max(16_384),
  /** Redirects followed, in order. Main redacts secrets from the URLs. */
  redirects: z
    .array(z.object({ status: z.number().int().min(300).max(399), url: z.string().max(16_384) }))
    .max(API_REDIRECT_MAX),
  contentType: z.string().max(1024).nullable(),
  /** Body bytes after decompression. */
  decodedBytes: z.number().int().nonnegative(),
  /** The Content-Length header, which counts compressed bytes when the body was compressed. */
  contentLength: z.number().int().nonnegative().nullable(),
  /** From sending until the last body byte arrived. */
  timeMs: z.number().nonnegative(),
  body: apiResponseBodySchema,
});
export type ApiResponseSummary = z.infer<typeof apiResponseSummarySchema>;

// ---- Errors ----

export const apiCertificateSchema = z.object({
  subject: z.string().max(1024),
  issuer: z.string().max(1024),
  /** SHA-256 of the DER certificate, as Electron reports it ("sha256/..."). */
  fingerprint256: z.string().max(256),
  /** Epoch seconds. */
  validStart: z.number().int(),
  validExpiry: z.number().int(),
});
export type ApiCertificate = z.infer<typeof apiCertificateSchema>;

const message = z.string().max(1024);

/**
 * Why a request, a curl copy or a spec load failed. Main redacts secrets
 * from every string in here before it reaches a renderer.
 */
export const apiErrorSchema = z.discriminatedUnion('code', [
  /**
   * The certificate failed the check and is not trusted for this host. The
   * tab offers api:cert:trust. certificate is null when main did not see the
   * failure (it was not the last one for that host).
   */
  z.object({
    code: z.literal('cert-invalid'),
    hostname: z.string().max(255),
    reason: message,
    certificate: apiCertificateSchema.nullable(),
  }),
  /** A redirect to another origin that would send the body again. The tab asks, then sends again with that origin allowed. */
  z.object({
    code: z.literal('redirect-needs-confirmation'),
    status: z.number().int().min(300).max(399),
    fromOrigin: apiOriginSchema,
    toOrigin: apiOriginSchema,
  }),
  z.object({ code: z.literal('too-many-redirects'), limit: z.number().int().positive() }),
  /** The user declined sending a secret to an origin it was not sent to before. */
  z.object({
    code: z.literal('secret-origin-denied'),
    secretName: apiSecretNameSchema,
    origin: apiOriginSchema,
  }),
  /** A variable or secret has no value. vaultLocked: the vault could not be read. */
  z.object({
    code: z.literal('unresolved-variable'),
    name: z.string().max(256),
    secret: z.boolean(),
    vaultLocked: z.boolean(),
  }),
  /** A header Electron's net refuses, or a name or value with CR or LF. */
  z.object({
    code: z.literal('forbidden-header'),
    name: z.string().max(1024),
    reason: z.enum(['forbidden', 'invalid']),
  }),
  z.object({
    code: z.literal('too-large'),
    what: z.enum(['body', 'headers']),
    limit: z.number().int().positive(),
  }),
  z.object({ code: z.literal('cancelled') }),
  z.object({ code: z.literal('timeout'), afterMs: z.number().int().positive() }),
  /** Any other network failure, e.g. "net::ERR_CONNECTION_REFUSED". */
  z.object({ code: z.literal('network'), message }),
  /** Not a URL after substitution, or a scheme other than http and https (first URL or a redirect). */
  z.object({ code: z.literal('invalid-url'), message }),
  /** The spec has remote $refs to origins not allowed yet. The tab asks, then loads again with them. */
  z.object({
    code: z.literal('spec-needs-consent'),
    origins: z.array(apiOriginSchema).min(1).max(API_SPEC_REF_DOCS_MAX),
  }),
  z.object({
    code: z.literal('spec-too-large'),
    what: z.enum(['document', 'documents', 'total', 'nodes', 'aliases']),
    limit: z.number().int().positive(),
  }),
  z.object({ code: z.literal('spec-timeout'), afterMs: z.number().int().positive() }),
  /** The spec is not JSON or YAML, or not an OpenAPI or Swagger document. */
  z.object({
    code: z.literal('parse-error'),
    message,
    line: z.number().int().positive().nullable(),
  }),
]);
export type ApiError = z.infer<typeof apiErrorSchema>;
export type ApiErrorCode = ApiError['code'];

/** Result of api:request:send. Failures are values, so the tab can show them by code. */
export const apiSendResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), response: apiResponseSummarySchema }),
  z.object({ ok: z.literal(false), error: apiErrorSchema }),
]);
export type ApiSendResult = z.infer<typeof apiSendResultSchema>;

// ---- History ----

export const apiHistoryEntrySchema = z.object({
  id: z.string().min(1).max(128),
  /** Epoch ms when the request was sent. */
  sentAt: z.number().int().nonnegative(),
  /** The template as sent, never resolved. Token-like literals are masked. */
  template: apiRequestTemplateSchema,
  /** Collection name, or null for a scratch request. */
  collectionName: z.string().max(256).nullable(),
  status: z.number().int().min(100).max(999).nullable(),
  errorCode: z.string().max(64).nullable(),
  timeMs: z.number().nonnegative().nullable(),
});
export type ApiHistoryEntry = z.infer<typeof apiHistoryEntrySchema>;

// ---- Spec view model ----

/**
 * One schema as the spec tab shows it, built by api-spec-host. Rendered to
 * API_SPEC_SCHEMA_DEPTH_MAX levels: deeper nodes have truncated set. A
 * reference already open on the path to the root has cycle set and no
 * children. All text is plain text: the tab never renders it as HTML or
 * Markdown.
 */
export interface ApiSchemaNode {
  /** e.g. "object", "array", "string", "integer | null", or null when the schema has no type. */
  type: string | null;
  format: string | null;
  title: string | null;
  description: string | null;
  /** Name of the component it came from, e.g. "Pet", or null for an inline schema. */
  refName: string | null;
  nullable: boolean;
  deprecated: boolean;
  /** Enum values as JSON text. */
  enumValues: string[];
  /** Example or default as JSON text. */
  example: string | null;
  properties: { name: string; required: boolean; schema: ApiSchemaNode }[];
  items: ApiSchemaNode | null;
  composition: { kind: 'allOf' | 'oneOf' | 'anyOf'; schemas: ApiSchemaNode[] } | null;
  cycle: boolean;
  truncated: boolean;
}

const specText = z.string().max(16 * KIB);
const specName = z.string().max(1024);

export const apiSchemaNodeSchema: z.ZodType<ApiSchemaNode> = z.lazy(() =>
  z.object({
    type: z.string().max(256).nullable(),
    format: z.string().max(256).nullable(),
    title: specName.nullable(),
    description: specText.nullable(),
    refName: specName.nullable(),
    nullable: z.boolean(),
    deprecated: z.boolean(),
    enumValues: z.array(z.string().max(1024)).max(100),
    example: z
      .string()
      .max(64 * KIB)
      .nullable(),
    properties: z
      .array(z.object({ name: specName, required: z.boolean(), schema: apiSchemaNodeSchema }))
      .max(200),
    items: apiSchemaNodeSchema.nullable(),
    composition: z
      .object({
        kind: z.enum(['allOf', 'oneOf', 'anyOf']),
        schemas: z.array(apiSchemaNodeSchema).max(50),
      })
      .nullable(),
    cycle: z.boolean(),
    truncated: z.boolean(),
  }),
);

export const apiSpecMediaSchema = z.object({
  mediaType: z.string().max(256),
  schema: apiSchemaNodeSchema.nullable(),
  example: z
    .string()
    .max(64 * KIB)
    .nullable(),
});
export type ApiSpecMedia = z.infer<typeof apiSpecMediaSchema>;

export const apiSpecParameterSchema = z.object({
  name: specName,
  in: z.enum(['path', 'query', 'header', 'cookie']),
  required: z.boolean(),
  deprecated: z.boolean(),
  description: specText.nullable(),
  schema: apiSchemaNodeSchema.nullable(),
  example: z
    .string()
    .max(64 * KIB)
    .nullable(),
});
export type ApiSpecParameter = z.infer<typeof apiSpecParameterSchema>;

export const apiSpecOperationSchema = z.object({
  /** Stable within one view model: method and path, e.g. "get /pets/{petId}". */
  key: z.string().max(4096),
  operationId: specName.nullable(),
  method: z.enum(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']),
  path: z.string().max(4096),
  summary: specText.nullable(),
  description: specText.nullable(),
  deprecated: z.boolean(),
  parameters: z.array(apiSpecParameterSchema).max(200),
  requestBody: z
    .object({
      required: z.boolean(),
      description: specText.nullable(),
      contents: z.array(apiSpecMediaSchema).max(20),
    })
    .nullable(),
  responses: z
    .array(
      z.object({
        /** "200", "4XX" or "default". */
        status: z.string().max(16),
        description: specText.nullable(),
        contents: z.array(apiSpecMediaSchema).max(20),
      }),
    )
    .max(100),
  /** Names of the security schemes that apply, for the tab to suggest an auth kind. */
  security: z.array(specName).max(50),
});
export type ApiSpecOperation = z.infer<typeof apiSpecOperationSchema>;

export const apiSpecViewSchema = z.object({
  format: z.enum(['swagger-2.0', 'openapi-3.0', 'openapi-3.1']),
  title: specName,
  /** info.version. */
  apiVersion: z.string().max(256),
  description: specText.nullable(),
  /** Base URLs from servers[] (or host and basePath in Swagger 2.0), unresolved. */
  servers: z
    .array(z.object({ url: z.string().max(4096), description: specText.nullable() }))
    .max(50),
  /** Operations by tag, in the spec's tag order. tag null holds untagged operations. */
  tags: z
    .array(
      z.object({
        tag: specName.nullable(),
        description: specText.nullable(),
        operations: z.array(apiSpecOperationSchema).max(API_SPEC_OPERATIONS_MAX),
      }),
    )
    .max(1000),
  /** Validation problems and dropped parts. They never stop the spec from showing. */
  warnings: z
    .array(z.object({ message: specText, path: z.string().max(4096).nullable() }))
    .max(API_SPEC_WARNINGS_MAX),
  /**
   * True when the spec came from a URL. The tab then flags servers and Try it
   * targets on loopback, private and link-local addresses.
   */
  remote: z.boolean(),
  /** Some operations, schemas or warnings were cut to the limits. */
  truncated: z.boolean(),
});
export type ApiSpecView = z.infer<typeof apiSpecViewSchema>;

/** Result of api:spec:openFile and api:spec:openUrl. */
export const apiSpecResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), spec: apiSpecViewSchema }),
  z.object({ ok: z.literal(false), error: apiErrorSchema }),
]);
export type ApiSpecResult = z.infer<typeof apiSpecResultSchema>;
