import { randomBytes } from 'node:crypto';
import type { ApiRequestTemplate } from '@boafodesk/contracts';
import { resolveTemplate, type Lookup, type ResolveResult, type ResolveValues } from './resolve';

/** Quotes one argument for a POSIX shell: single quotes, with ' written as '\''. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Builds a curl command line for the template. Secrets are resolved to
 * random lower-case markers, which survive URL and form encoding unchanged, and the
 * markers are then written as <secret:name>. A missing secret fails as a
 * send would. Basic auth becomes -u so the password stays readable as
 * <secret:name> instead of hiding inside base64.
 */
export function buildCurl(
  template: ApiRequestTemplate,
  values: ResolveValues,
): { ok: true; text: string } | Extract<ResolveResult, { ok: false }> {
  const markers = new Map<string, string>();
  const mark = (lookup: Lookup): Lookup => {
    if (!lookup.ok || lookup.secret === null) return lookup;
    let marker = [...markers.entries()].find(([, name]) => name === lookup.secret?.name)?.[0];
    if (marker === undefined) {
      marker = `x${randomBytes(12).toString('hex')}`;
      markers.set(marker, lookup.secret.name);
    }
    return { ok: true, value: marker, secret: { ...lookup.secret, value: marker } };
  };
  const result = resolveTemplate(template, {
    variable: (name) => mark(values.variable(name)),
    secret: (name) => mark(values.secret(name)),
  });
  if (!result.ok) return result;
  const { request, basic } = result.resolved;
  const unmark = (text: string): string => {
    let out = text;
    for (const [marker, name] of markers) out = out.split(marker).join(`<secret:${name}>`);
    return out;
  };

  const args: string[] = ['curl'];
  if (request.method === 'HEAD') args.push('--head');
  else if (request.method !== 'GET' || request.body !== null) {
    args.push('-X', request.method);
  }
  args.push(shellQuote(unmark(request.url)));
  for (const header of request.headers) {
    if (basic && header.name === 'Authorization') continue;
    args.push('-H', shellQuote(unmark(`${header.name}: ${header.value}`)));
  }
  if (basic) args.push('-u', shellQuote(unmark(`${basic.username}:${basic.password.value}`)));
  if (request.body !== null) args.push('--data-raw', shellQuote(unmark(request.body)));
  return { ok: true, text: args.join(' ') };
}
