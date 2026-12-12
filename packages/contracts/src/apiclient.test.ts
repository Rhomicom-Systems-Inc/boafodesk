import { describe, expect, it } from 'vitest';
import {
  apiOriginSchema,
  apiRequestSlugSchema,
  apiRequestTemplateSchema,
  apiSchemaNodeSchema,
  type ApiSchemaNode,
} from './apiclient';
import { invokeChannels } from './ipc';

describe('apiOriginSchema', () => {
  it('accepts http and https origins only', () => {
    expect(apiOriginSchema.safeParse('https://api.example.com').success).toBe(true);
    expect(apiOriginSchema.safeParse('http://127.0.0.1:8080').success).toBe(true);
    expect(apiOriginSchema.safeParse('https://api.example.com/').success).toBe(false);
    expect(apiOriginSchema.safeParse('https://api.example.com/v1').success).toBe(false);
    expect(apiOriginSchema.safeParse('file:///etc/passwd').success).toBe(false);
    expect(apiOriginSchema.safeParse('ftp://example.com').success).toBe(false);
    expect(apiOriginSchema.safeParse('not a url').success).toBe(false);
  });
});

describe('apiRequestSlugSchema', () => {
  it('refuses traversal, upper case and Windows reserved names', () => {
    expect(apiRequestSlugSchema.safeParse('list-pets').success).toBe(true);
    expect(apiRequestSlugSchema.safeParse('../secrets').success).toBe(false);
    expect(apiRequestSlugSchema.safeParse('ListPets').success).toBe(false);
    expect(apiRequestSlugSchema.safeParse('con').success).toBe(false);
    expect(apiRequestSlugSchema.safeParse('lpt1').success).toBe(false);
    expect(apiRequestSlugSchema.safeParse('console').success).toBe(true);
  });
});

describe('apiRequestTemplateSchema', () => {
  it('fills defaults for a minimal request', () => {
    const template = apiRequestTemplateSchema.parse({
      version: 1,
      name: 'List pets',
      method: 'GET',
      url: '{{baseUrl}}/pets',
    });
    expect(template.body).toEqual({ kind: 'none' });
    expect(template.auth).toEqual({ kind: 'none' });
    expect(template.headers).toEqual([]);
  });

  it('holds secret names, never values, for auth', () => {
    const parsed = apiRequestTemplateSchema.safeParse({
      version: 1,
      name: 'Me',
      method: 'GET',
      url: 'https://api.example.com/me',
      auth: { kind: 'bearer', token: 'abc' },
    });
    expect(parsed.success).toBe(false);
  });
});

describe('apiSchemaNodeSchema', () => {
  it('parses nested nodes with a cycle marker', () => {
    const leaf: ApiSchemaNode = {
      type: 'object',
      format: null,
      title: null,
      description: null,
      refName: 'Node',
      nullable: false,
      deprecated: false,
      enumValues: [],
      example: null,
      properties: [],
      items: null,
      composition: null,
      cycle: true,
      truncated: false,
    };
    const root: ApiSchemaNode = {
      ...leaf,
      cycle: false,
      properties: [{ name: 'next', required: false, schema: leaf }],
    };
    expect(apiSchemaNodeSchema.parse(root)).toEqual(root);
  });
});

describe('api channels', () => {
  it('never return a secret value from the secret list', () => {
    const response = invokeChannels['api:secret:list'].response.parse({
      secrets: [{ name: 'token', origins: ['https://api.example.com'], value: 'abc' }],
    });
    expect(response.secrets[0]).toEqual({ name: 'token', origins: ['https://api.example.com'] });
  });
});
