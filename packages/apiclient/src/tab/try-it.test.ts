import { describe, expect, it } from 'vitest';
import { apiRequestTemplateSchema } from '@boafodesk/contracts';
import { operation, schema } from './spec-fixtures';
import { templateTokenPattern } from '../shared/template-text';
import { buildTryItTemplate, escapeSpecText } from './try-it';

describe('escapeSpecText', () => {
  it.each([
    '{{secret:token}}',
    '{{{secret:token}}}',
    '{{{{a}}}}',
    'a{{b}}c{{d}}',
    '\\{{secret:x}}',
  ])('leaves no reference in %s', (text) => {
    const escaped = escapeSpecText(text);
    const references = [...escaped.matchAll(templateTokenPattern())].filter(
      (match) => match[2] !== undefined,
    );
    expect(references).toEqual([]);
  });

  it('keeps single braces and text without braces', () => {
    expect(escapeSpecText('/pets/{petId}')).toBe('/pets/{petId}');
    expect(escapeSpecText('plain')).toBe('plain');
  });
});

describe('buildTryItTemplate', () => {
  it('fills method, URL, path and query parameters from the operation', () => {
    const built = buildTryItTemplate(operation(), 'https://api.example.com/v1/', null);
    expect(built?.template.method).toBe('GET');
    expect(built?.template.url).toBe('https://api.example.com/v1/pets/{petId}');
    expect(built?.template.pathParams).toEqual([{ name: 'petId', value: '7' }]);
    expect(built?.template.params).toEqual([{ name: 'verbose', value: '', enabled: false }]);
    expect(built?.escaped).toBe(false);
    expect(apiRequestTemplateSchema.safeParse(built?.template).success).toBe(true);
  });

  it('escapes {{ in every string the spec supplies, so it cannot form a variable reference', () => {
    const evil = '{{secret:prod-token}}';
    const built = buildTryItTemplate(
      operation({
        summary: `Pet ${evil}`,
        path: `/pets/${evil}/{petId}`,
        parameters: [
          {
            name: evil,
            in: 'query',
            required: true,
            deprecated: false,
            description: null,
            schema: null,
            example: evil,
          },
          {
            name: 'X-H',
            in: 'header',
            required: true,
            deprecated: false,
            description: null,
            schema: null,
            example: evil,
          },
          {
            name: 'petId',
            in: 'path',
            required: true,
            deprecated: false,
            description: null,
            schema: null,
            example: evil,
          },
        ],
        requestBody: {
          required: true,
          description: null,
          contents: [{ mediaType: 'application/json', schema: null, example: `{"a":"${evil}"}` }],
        },
      }),
      `https://x.example/${evil}`,
      null,
    );
    expect(built?.escaped).toBe(true);
    // Escaped `\{{` is literal text. An unescaped `{{` would be a reference.
    expect(JSON.stringify(built?.template)).not.toMatch(/(?<!\\)\{\{/);
    expect(built?.template.name).not.toMatch(/(?<!\\)\{\{/);
    expect(built?.template.body.kind).toBe('json');
  });

  it('builds form fields from the body schema and a raw body for other types', () => {
    const form = buildTryItTemplate(
      operation({
        requestBody: {
          required: true,
          description: null,
          contents: [
            {
              mediaType: 'application/x-www-form-urlencoded',
              schema: schema({
                type: 'object',
                properties: [{ name: 'a', required: true, schema: schema({ example: '1' }) }],
              }),
              example: null,
            },
          ],
        },
      }),
      'https://x.example',
      null,
    );
    expect(form?.template.body).toEqual({
      kind: 'form',
      fields: [{ name: 'a', value: '1', enabled: true }],
    });
    const raw = buildTryItTemplate(
      operation({
        requestBody: {
          required: false,
          description: null,
          contents: [{ mediaType: 'text/plain', schema: null, example: 'hi' }],
        },
      }),
      'https://x.example',
      null,
    );
    expect(raw?.template.body).toEqual({ kind: 'raw', text: 'hi', contentType: 'text/plain' });
  });

  it('skips cookie parameters and headers the network layer refuses', () => {
    const built = buildTryItTemplate(
      operation({
        parameters: [
          {
            name: 'Host',
            in: 'header',
            required: true,
            deprecated: false,
            description: null,
            schema: null,
            example: null,
          },
          {
            name: 'sid',
            in: 'cookie',
            required: true,
            deprecated: false,
            description: null,
            schema: null,
            example: null,
          },
        ],
      }),
      'https://x.example',
      null,
    );
    expect(built?.template.headers).toEqual([]);
    expect(built?.template.params).toEqual([]);
  });

  it('resolves a relative server against the spec URL, and refuses TRACE', () => {
    const built = buildTryItTemplate(operation(), '/v2', 'https://specs.example.org/openapi.json');
    expect(built?.template.url).toBe('https://specs.example.org/v2/pets/{petId}');
    expect(
      buildTryItTemplate(operation({ method: 'trace' }), 'https://x.example', null),
    ).toBeNull();
  });
});
