import type {
  ApiEnvironmentsFile,
  ApiRequestTemplate,
  ApiTokenFinding,
} from '@boafodesk/contracts';
import { templateTokenPattern } from './template-text';

/**
 * Finds values that look like credentials typed into plain fields: Bearer and
 * Basic values, JWTs, well-known key prefixes, passwords in URLs and long
 * high-entropy strings. Main runs it before writing a collection file and on
 * history entries; the request tab runs it on its session state. Pure, so it
 * runs in main and in a renderer. `{{...}}` references are never findings.
 */

export type TokenReason = ApiTokenFinding['reason'];

/** A token-like part of a text, from start up to (not including) end. */
export interface TokenSpan {
  readonly reason: TokenReason;
  readonly start: number;
  readonly end: number;
}

/** What maskTemplate and maskText put in place of a token. */
export const TOKEN_MASK = '***';

/** Candidates for the entropy check: long runs of token characters. */
const CANDIDATE = /[A-Za-z0-9+_-]{32,}={0,2}/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Bits per character above which a long candidate counts as random. */
const ENTROPY_MIN = 3.5;

/** Well-known prefixes of API keys and access tokens, as generic patterns. */
const KEY_PREFIXES: readonly RegExp[] = [
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
];

function entropy(text: string): number {
  const counts = new Map<string, number>();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const p = count / text.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/** True when `value` is base64 of "user:password", as Basic auth sends it. */
function isBasicCredential(value: string): boolean {
  try {
    return atob(value).includes(':');
  } catch {
    return false;
  }
}

/** Blanks out `{{...}}` references so their names are never findings and never join two runs. */
function blankReferences(text: string): string {
  return text.replace(templateTokenPattern(), (match) => ' '.repeat(match.length));
}

function collect(text: string, pattern: RegExp, reason: TokenReason, group = 0): TokenSpan[] {
  const spans: TokenSpan[] = [];
  for (const match of text.matchAll(pattern)) {
    const part = match[group];
    if (part === undefined || part === '') continue;
    const start = (match.index ?? 0) + (group === 0 ? 0 : match[0].indexOf(part));
    spans.push({ reason, start, end: start + part.length });
  }
  return spans;
}

/** Token-like parts of `text`, in order and not overlapping. */
export function scanForTokens(text: string): TokenSpan[] {
  if (text.length < 8) return [];
  const plain = blankReferences(text);
  const found: TokenSpan[] = [
    ...collect(plain, /\b[a-z][a-z0-9+.-]*:\/\/[^\s/?#@:]*:([^\s/?#@]+)@/gi, 'url-userinfo', 1),
    ...collect(plain, /\beyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g, 'jwt'),
    ...collect(plain, /\bBearer\s+([^\s'",;]{8,})/gi, 'bearer', 1),
    ...collect(plain, /\bBasic\s+([A-Za-z0-9+/]{6,}={0,2})/gi, 'basic', 1).filter((span) =>
      isBasicCredential(plain.slice(span.start, span.end)),
    ),
    ...KEY_PREFIXES.flatMap((pattern) => collect(plain, pattern, 'key-prefix')),
    ...collect(plain, CANDIDATE, 'high-entropy').filter((span) => {
      const value = plain.slice(span.start, span.end);
      return (
        !UUID.test(value) &&
        /[0-9]/.test(value) &&
        /[A-Za-z]/.test(value) &&
        entropy(value) >= ENTROPY_MIN
      );
    }),
  ];
  // Earlier entries win: the list above runs from most to least specific.
  const kept: TokenSpan[] = [];
  for (const span of found) {
    if (kept.some((other) => span.start < other.end && other.start < span.end)) continue;
    kept.push(span);
  }
  return kept.sort((a, b) => a.start - b.start);
}

/** `text` with every token-like part replaced by `mask`. */
export function maskText(text: string, mask: string = TOKEN_MASK): string {
  let result = text;
  for (const span of scanForTokens(text).reverse()) {
    result = result.slice(0, span.start) + mask + result.slice(span.end);
  }
  return result;
}

function findingsFor(
  where: ApiTokenFinding['where'],
  name: string | null,
  value: string,
): ApiTokenFinding[] {
  const reasons = new Set(scanForTokens(value).map((span) => span.reason));
  return [...reasons].map((reason) => ({ where, name, reason }));
}

/** Findings in a request template's plain fields. Secret references are never findings. */
export function scanTemplate(template: ApiRequestTemplate): ApiTokenFinding[] {
  const findings: ApiTokenFinding[] = [
    ...findingsFor('url', null, template.url),
    ...template.pathParams.flatMap((row) => findingsFor('pathParam', row.name, row.value)),
    ...template.params.flatMap((row) => findingsFor('param', row.name, row.value)),
    ...template.headers.flatMap((row) => findingsFor('header', row.name, row.value)),
  ];
  const body = template.body;
  if (body.kind === 'json' || body.kind === 'raw') {
    findings.push(...findingsFor('body', null, body.text));
  } else if (body.kind === 'form') {
    findings.push(...body.fields.flatMap((row) => findingsFor('formField', row.name, row.value)));
  }
  return findings;
}

/** Findings in the plain variables of an environments file. */
export function scanEnvironments(file: ApiEnvironmentsFile): ApiTokenFinding[] {
  return file.environments.flatMap((environment) =>
    environment.variables.flatMap((variable) =>
      findingsFor('variable', variable.name, variable.value),
    ),
  );
}

/** A copy of the template with token-like parts of plain fields replaced by `mask`. */
export function maskTemplate(
  template: ApiRequestTemplate,
  mask: string = TOKEN_MASK,
): ApiRequestTemplate {
  const rows = <T extends { value: string }>(list: readonly T[]): T[] =>
    list.map((row) => ({ ...row, value: maskText(row.value, mask) }));
  const body = template.body;
  return {
    ...template,
    url: maskText(template.url, mask),
    pathParams: rows(template.pathParams),
    params: rows(template.params),
    headers: rows(template.headers),
    body:
      body.kind === 'json' || body.kind === 'raw'
        ? { ...body, text: maskText(body.text, mask) }
        : body.kind === 'form'
          ? { ...body, fields: rows(body.fields) }
          : body,
  };
}
