import {
  API_FORBIDDEN_HEADERS,
  API_BODY_TEXT_MAX_CHARS,
  type ApiKeyValue,
  type ApiMethod,
  type ApiRequestTemplate,
  type ApiSchemaNode,
  type ApiSpecMedia,
  type ApiSpecOperation,
} from '@boafodesk/contracts';
import { escapeTemplateText } from '../shared/template-text';

/**
 * Makes spec text safe to put in a request template. The template language
 * reads `{{name}}` and `{{secret:name}}`, so a spec could name a vault secret
 * and have it sent to the server the spec chose. escapeTemplateText puts a
 * backslash before every `{{`, which main reads as literal braces.
 */
export function escapeSpecText(text: string): string {
  return escapeTemplateText(text);
}

/** True if escaping changed the text. */
export function wasEscaped(text: string): boolean {
  return escapeSpecText(text) !== text;
}

const FORBIDDEN = new Set<string>(API_FORBIDDEN_HEADERS);

/** The methods the request tab can send. TRACE is not one of them. */
export function tryItMethod(operation: ApiSpecOperation): ApiMethod | null {
  const upper = operation.method.toUpperCase();
  return upper === 'TRACE' ? null : (upper as ApiMethod);
}

function joinUrl(server: string, path: string, specUrl: string | null): string {
  let base = server;
  if (base.startsWith('/') && specUrl !== null) {
    try {
      base = new URL(base, specUrl).href;
    } catch {
      // A relative server with no usable base stays relative. The user edits the URL.
    }
  }
  return `${base.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
}

function exampleOfSchema(node: ApiSchemaNode | null): string {
  return node?.example ?? '';
}

function pickMedia(contents: readonly ApiSpecMedia[]): ApiSpecMedia | null {
  return (
    contents.find((media) => /json/i.test(media.mediaType)) ??
    contents.find((media) => media.mediaType === 'application/x-www-form-urlencoded') ??
    contents[0] ??
    null
  );
}

export interface TryItResult {
  readonly template: ApiRequestTemplate;
  /** Some text from the spec held `{{` and was changed. */
  readonly escaped: boolean;
}

/**
 * A request template filled from an operation and a chosen server. Pure: it
 * never sends anything. Every string from the spec goes through
 * escapeSpecText. Path parameters become rows for `{name}` in the URL.
 */
export function buildTryItTemplate(
  operation: ApiSpecOperation,
  server: string,
  specUrl: string | null,
): TryItResult | null {
  const method = tryItMethod(operation);
  if (method === null) return null;
  let escaped = false;
  const safe = (text: string): string => {
    if (wasEscaped(text)) escaped = true;
    return escapeSpecText(text);
  };

  const pathParams: { name: string; value: string }[] = [];
  const params: ApiKeyValue[] = [];
  const headers: ApiKeyValue[] = [];
  for (const parameter of operation.parameters) {
    const value = safe(parameter.example ?? exampleOfSchema(parameter.schema));
    const name = safe(parameter.name);
    if (parameter.in === 'path') pathParams.push({ name, value });
    else if (parameter.in === 'query') {
      params.push({ name, value, enabled: parameter.required });
    } else if (parameter.in === 'header' && !FORBIDDEN.has(parameter.name.toLowerCase())) {
      headers.push({ name, value, enabled: parameter.required });
    }
  }

  let body: ApiRequestTemplate['body'] = { kind: 'none' };
  const media = operation.requestBody ? pickMedia(operation.requestBody.contents) : null;
  if (media) {
    const text = safe(media.example ?? exampleOfSchema(media.schema)).slice(
      0,
      API_BODY_TEXT_MAX_CHARS,
    );
    if (/json/i.test(media.mediaType)) body = { kind: 'json', text };
    else if (media.mediaType === 'application/x-www-form-urlencoded') {
      body = {
        kind: 'form',
        fields: (media.schema?.properties ?? []).map((property) => ({
          name: safe(property.name),
          value: safe(property.schema.example ?? ''),
          enabled: property.required,
        })),
      };
    } else body = { kind: 'raw', text, contentType: safe(media.mediaType).slice(0, 256) };
  }

  const label = operation.summary ?? operation.operationId ?? operation.key;
  const name = safe(label).trim().slice(0, 256) || 'Request';
  return {
    template: {
      version: 1,
      name,
      method,
      url: safe(joinUrl(server, operation.path, specUrl)),
      pathParams,
      params,
      headers,
      body,
      auth: { kind: 'none' },
    },
    escaped,
  };
}
