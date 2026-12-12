import {
  API_FORBIDDEN_HEADERS,
  type ApiError,
  type ApiKeyValue,
  type ApiRequestTemplate,
} from '@boafodesk/contracts';
import type { ResolvedHeader, ResolvedRequest } from '../shared/api-host-protocol';
import { templateTokenPattern } from '../shared/template-text';

/**
 * Turns a request template into the request api-host sends. One pass: every
 * `{{name}}` and `{{secret:name}}` is replaced once and the inserted values
 * are never searched again. Path parameters fill `{name}` in the URL's path.
 * Pure: main loads the values first (see templateReferences).
 */

/** A vault secret that went into the request. */
export interface UsedSecret {
  /** The name the template used, e.g. "token". */
  readonly name: string;
  /** Its vault key, for origin binding. */
  readonly key: string;
  readonly value: string;
}

export type Lookup =
  | { readonly ok: true; readonly value: string; readonly secret: UsedSecret | null }
  | { readonly ok: false; readonly secret: boolean; readonly vaultLocked: boolean };

/** Values for one request, loaded by main before resolving. */
export interface ResolveValues {
  /** `{{name}}`: a plain or secret variable of the environment. */
  variable(name: string): Lookup;
  /** `{{secret:name}}` and the secret fields of auth. */
  secret(name: string): Lookup;
}

export interface Resolved {
  readonly request: Omit<ResolvedRequest, 'allowRedirectTo'>;
  /** Each secret once, in the order first used. */
  readonly secrets: readonly UsedSecret[];
  /** Basic auth parts, for curl's -u and for redacting the encoded header. Null without Basic auth. */
  readonly basic: { readonly username: string; readonly password: UsedSecret } | null;
}

export type ResolveResult = { ok: true; resolved: Resolved } | { ok: false; error: ApiError };

/** Names a template refers to, so main can load their values first. */
export function templateReferences(template: ApiRequestTemplate): {
  variables: Set<string>;
  secrets: Set<string>;
} {
  const variables = new Set<string>();
  const secrets = new Set<string>();
  const scan = (text: string): void => {
    for (const match of text.matchAll(templateTokenPattern())) {
      const name = match[2];
      if (name === undefined) continue;
      if (match[1]) secrets.add(name);
      else variables.add(name);
    }
  };
  scan(template.url);
  for (const row of template.pathParams) scan(row.value);
  for (const row of [...template.params, ...template.headers]) if (row.enabled) scan(row.value);
  const body = template.body;
  if (body.kind === 'json' || body.kind === 'raw') scan(body.text);
  if (body.kind === 'form') for (const row of body.fields) if (row.enabled) scan(row.value);
  const auth = template.auth;
  if (auth.kind === 'basic') {
    scan(auth.username);
    secrets.add(auth.passwordSecret);
  }
  if (auth.kind === 'bearer') secrets.add(auth.tokenSecret);
  if (auth.kind === 'apiKey') secrets.add(auth.valueSecret);
  return { variables, secrets };
}

/** RFC 9110 token characters, the only ones allowed in a header name. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const BAD_VALUE = /[\r\n\0]/;
const BODY_MAX = 4 * 1024 * 1024;

class ResolveFailure extends Error {
  constructor(readonly error: ApiError) {
    super(error.code);
  }
}

const unresolved = (name: string, lookup: Extract<Lookup, { ok: false }>): ResolveFailure =>
  new ResolveFailure({
    code: 'unresolved-variable',
    name,
    secret: lookup.secret,
    vaultLocked: lookup.vaultLocked,
  });

export function resolveTemplate(
  template: ApiRequestTemplate,
  values: ResolveValues,
): ResolveResult {
  try {
    return { ok: true, resolved: build(template, values) };
  } catch (error) {
    if (error instanceof ResolveFailure) return { ok: false, error: error.error };
    throw error;
  }
}

function build(template: ApiRequestTemplate, values: ResolveValues): Resolved {
  const used = new Map<string, UsedSecret>();

  const take = (lookup: Lookup, name: string): { value: string; secret: boolean } => {
    if (!lookup.ok) throw unresolved(name, lookup);
    if (lookup.secret && !used.has(lookup.secret.key)) used.set(lookup.secret.key, lookup.secret);
    return { value: lookup.value, secret: lookup.secret !== null };
  };

  /** Substitutes once. secret is true when any inserted value came from the vault. */
  const substitute = (
    text: string,
    pathParams?: ReadonlyMap<string, string>,
  ): { text: string; secret: boolean } => {
    let secret = false;
    const pattern = pathParams
      ? new RegExp(`${templateTokenPattern().source}|\\{([^{}/?#]{1,256})\\}`, 'g')
      : templateTokenPattern();
    const out = text.replace(
      pattern,
      (match: string, secretPrefix?: string, name?: string, ...rest: unknown[]) => {
        if (match === '\\{{') return '{{';
        // Without path parameters the pattern has no third group, and the
        // next argument is the match offset.
        const pathName = pathParams && typeof rest[0] === 'string' ? rest[0] : undefined;
        if (pathName !== undefined) {
          const value = pathParams?.get(pathName);
          if (value === undefined) return match;
          const filled = substitute(value);
          secret ||= filled.secret;
          return encodeURIComponent(filled.text);
        }
        if (name === undefined) return match;
        const found = take(secretPrefix ? values.secret(name) : values.variable(name), name);
        secret ||= found.secret;
        return found.value;
      },
    );
    return { text: out, secret };
  };

  // ---- URL ----
  const cut = template.url.search(/[?#]/);
  const pathText = cut === -1 ? template.url : template.url.slice(0, cut);
  const restText = cut === -1 ? '' : template.url.slice(cut);
  const pathParams = new Map(template.pathParams.map((row) => [row.name, row.value]));
  const path = substitute(pathText, pathParams);
  const rest = substitute(restText);
  let url: URL;
  try {
    url = new URL(path.text + rest.text);
  } catch {
    throw new ResolveFailure({ code: 'invalid-url', message: 'The URL is not valid.' });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ResolveFailure({ code: 'invalid-url', message: 'Only http and https URLs work.' });
  }
  const enabled = (rows: readonly ApiKeyValue[]): ApiKeyValue[] =>
    rows.filter((row) => row.enabled && row.name.trim() !== '');
  for (const row of enabled(template.params)) {
    url.searchParams.append(row.name, substitute(row.value).text);
  }

  // ---- auth ----
  const auth = template.auth;
  const authHeaders: ResolvedHeader[] = [];
  let basic: Resolved['basic'] = null;
  const secretValue = (name: string): UsedSecret => {
    const lookup = values.secret(name);
    take(lookup, name);
    if (!lookup.ok || lookup.secret === null) {
      throw unresolved(name, { ok: false, secret: true, vaultLocked: false });
    }
    return lookup.secret;
  };
  if (auth.kind === 'basic') {
    const username = substitute(auth.username).text;
    const password = secretValue(auth.passwordSecret);
    basic = { username, password };
    const encoded = Buffer.from(`${username}:${password.value}`, 'utf8').toString('base64');
    authHeaders.push({ name: 'Authorization', value: `Basic ${encoded}`, secret: true });
  } else if (auth.kind === 'bearer') {
    const token = secretValue(auth.tokenSecret);
    authHeaders.push({ name: 'Authorization', value: `Bearer ${token.value}`, secret: true });
  } else if (auth.kind === 'apiKey') {
    const key = secretValue(auth.valueSecret);
    if (auth.in === 'query') url.searchParams.append(auth.name, key.value);
    else authHeaders.push({ name: auth.name, value: key.value, secret: true });
  }

  // ---- headers ----
  const authNames = new Set(authHeaders.map((header) => header.name.toLowerCase()));
  const headers: ResolvedHeader[] = [];
  for (const row of enabled(template.headers)) {
    const name = row.name.trim();
    // The auth settings win over a typed header of the same name.
    if (authNames.has(name.toLowerCase())) continue;
    const value = substitute(row.value);
    headers.push({ name, value: value.text, secret: value.secret });
  }
  headers.push(...authHeaders);

  // ---- body ----
  const body = template.body;
  let bodyText: string | null = null;
  let contentType: string | null = null;
  if (body.kind === 'json') {
    bodyText = substitute(body.text).text;
    contentType = 'application/json';
  } else if (body.kind === 'form') {
    const form = new URLSearchParams();
    for (const row of enabled(body.fields)) form.append(row.name, substitute(row.value).text);
    bodyText = form.toString();
    contentType = 'application/x-www-form-urlencoded';
  } else if (body.kind === 'raw') {
    bodyText = substitute(body.text).text;
    contentType = body.contentType.trim() === '' ? null : body.contentType.trim();
  }
  if (contentType && !headers.some((header) => header.name.toLowerCase() === 'content-type')) {
    headers.push({ name: 'Content-Type', value: contentType, secret: false });
  }
  if (bodyText !== null && bodyText.length > BODY_MAX) {
    throw new ResolveFailure({ code: 'too-large', what: 'body', limit: BODY_MAX });
  }

  for (const header of headers) {
    if (!HEADER_NAME.test(header.name) || BAD_VALUE.test(header.value)) {
      throw new ResolveFailure({
        code: 'forbidden-header',
        name: header.name.replace(/[\r\n\0]/g, ' ').slice(0, 1024),
        reason: 'invalid',
      });
    }
    if ((API_FORBIDDEN_HEADERS as readonly string[]).includes(header.name.toLowerCase())) {
      throw new ResolveFailure({
        code: 'forbidden-header',
        name: header.name,
        reason: 'forbidden',
      });
    }
  }

  return {
    request: { method: template.method, url: url.href, headers, body: bodyText },
    secrets: [...used.values()],
    basic,
  };
}
