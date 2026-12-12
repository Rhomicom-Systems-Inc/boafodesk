import type { ApiKeyValue, ApiRequestTemplate, ApiTokenFinding } from '@boafodesk/contracts';
import { scanForTokens } from '../shared/token-scan';

type Where = ApiTokenFinding['where'];

function strip(text: string, where: Where, name: string | null, found: ApiTokenFinding[]): string {
  const findings = scanForTokens(text);
  if (findings.length === 0) return text;
  let out = '';
  let from = 0;
  for (const finding of findings) {
    out += text.slice(from, finding.start);
    from = finding.end;
    found.push({ where, name, reason: finding.reason });
  }
  return out + text.slice(from);
}

function stripRows(rows: readonly ApiKeyValue[], where: Where, found: ApiTokenFinding[]) {
  return rows.map((row) => ({ ...row, value: strip(row.value, where, row.name, found) }));
}

/**
 * The template with token-like literals removed, and what was removed. Used
 * for session state, so a token typed into a plain field is never written to
 * the session file. Secret fields hold vault names only, so they are kept.
 */
export function stripTokens(template: ApiRequestTemplate): {
  template: ApiRequestTemplate;
  findings: ApiTokenFinding[];
} {
  const found: ApiTokenFinding[] = [];
  const body = template.body;
  const stripped: ApiRequestTemplate = {
    ...template,
    url: strip(template.url, 'url', null, found),
    pathParams: template.pathParams.map((row) => ({
      ...row,
      value: strip(row.value, 'pathParam', row.name, found),
    })),
    params: stripRows(template.params, 'param', found),
    headers: stripRows(template.headers, 'header', found),
    body:
      body.kind === 'json' || body.kind === 'raw'
        ? { ...body, text: strip(body.text, 'body', null, found) }
        : body.kind === 'form'
          ? { ...body, fields: stripRows(body.fields, 'formField', found) }
          : body,
  };
  return { template: stripped, findings: found };
}
