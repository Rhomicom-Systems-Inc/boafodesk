import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  apiSpecViewSchema,
  type ApiError,
  type ApiSchemaNode,
  type ApiSpecOperation,
  type ApiSpecView,
} from '@boafodesk/contracts';
import { describe, expect, it } from 'vitest';
import type { SpecHostEvent } from '../shared/spec-host-protocol';
import type { FetchOutcome } from './loader';
import { SpecHostService } from './service';

const fixture = (name: string): string => readFileSync(join(__dirname, 'fixtures', name), 'utf8');

interface JobResult {
  events: SpecHostEvent[];
  fetched: string[];
  spec: ApiSpecView | null;
  error: ApiError | null;
}

async function parse(
  text: string,
  options: {
    baseUrl?: string | null;
    allowedOrigins?: string[];
    fetch?: (url: string) => FetchOutcome;
  } = {},
): Promise<JobResult> {
  const events: SpecHostEvent[] = [];
  const fetched: string[] = [];
  const service: SpecHostService = new SpecHostService((event) => {
    events.push(event);
    if (event.type === 'fetch') {
      fetched.push(event.url);
      const result = options.fetch?.(event.url) ?? {
        ok: false,
        error: { code: 'network', message: 'no fetch in this test' },
      };
      queueMicrotask(() =>
        service.handle({ type: 'fetch:result', fetchId: event.fetchId, result }),
      );
    }
  });
  await service.parse({
    type: 'parse',
    jobId: 'job-1',
    text,
    baseUrl: options.baseUrl ?? null,
    allowedOrigins: options.allowedOrigins ?? [],
  });
  const last = events.at(-1);
  if (last?.type === 'done') expect(apiSpecViewSchema.safeParse(last.spec).success).toBe(true);
  return {
    events,
    fetched,
    spec: last?.type === 'done' ? last.spec : null,
    error: last?.type === 'failed' ? last.error : null,
  };
}

function operation(spec: ApiSpecView | null, key: string): ApiSpecOperation {
  const found = spec?.tags.flatMap((group) => group.operations).find((op) => op.key === key);
  if (!found) throw new Error(`no operation ${key}`);
  return found;
}

function property(node: ApiSchemaNode | null | undefined, name: string): ApiSchemaNode {
  const found = node?.properties.find((entry) => entry.name === name);
  if (!found) throw new Error(`no property ${name}`);
  return found.schema;
}

describe('SpecHostService with the fixtures', () => {
  it('reads a Swagger 2.0 spec', async () => {
    const { spec, fetched } = await parse(fixture('swagger-2.0.json'));
    expect(fetched).toEqual([]);
    expect(spec).toMatchObject({
      format: 'swagger-2.0',
      title: 'Pet Store',
      apiVersion: '1.0.0',
      remote: false,
      truncated: false,
      servers: [
        { url: 'https://petstore.example.com/v1', description: null },
        { url: 'http://petstore.example.com/v1', description: null },
      ],
    });
    expect(spec?.warnings).toEqual([]);
    expect(spec?.tags.map((group) => group.tag)).toEqual(['pets', null]);
    expect(spec?.tags[0]?.description).toBe('Everything about pets');

    const getPet = operation(spec, 'get /pets/{petId}');
    expect(getPet.parameters.map((p) => [p.name, p.in, p.required])).toEqual([
      ['petId', 'path', true],
      ['fields', 'query', false],
    ]);
    expect(getPet.parameters[1]?.schema?.items?.type).toBe('string');
    expect(getPet.security).toEqual(['api_key']);
    const ok = getPet.responses.find((r) => r.status === '200');
    expect(ok?.contents[0]?.mediaType).toBe('application/json');
    expect(ok?.contents[0]?.schema?.refName).toBe('Pet');
    expect(property(ok?.contents[0]?.schema, 'name')).toMatchObject({
      type: 'string',
      example: '"Rex"',
    });
    expect(property(ok?.contents[0]?.schema, 'status').enumValues).toEqual([
      '"available"',
      '"sold"',
    ]);
    expect(property(ok?.contents[0]?.schema, 'tag').nullable).toBe(true);
    expect(ok?.contents[0]?.example).toContain('"name": "Rex"');

    const put = operation(spec, 'put /pets/{petId}');
    expect(put.requestBody).toMatchObject({
      required: true,
      contents: [{ mediaType: 'application/json' }],
    });
    expect(put.requestBody?.contents[0]?.schema?.refName).toBe('Pet');

    const photo = operation(spec, 'post /pets/{petId}/photo');
    expect(photo.requestBody?.contents[0]?.mediaType).toBe('multipart/form-data');
    expect(
      photo.requestBody?.contents[0]?.schema?.properties.map((p) => [p.name, p.required]),
    ).toEqual([
      ['file', true],
      ['caption', false],
    ]);
    expect(operation(spec, 'get /health').security).toEqual([]);
  });

  it('reads an OpenAPI 3.0 spec in YAML', async () => {
    const { spec } = await parse(fixture('openapi-3.0.yaml'));
    expect(spec?.format).toBe('openapi-3.0');
    expect(spec?.description).toContain('<script>alert(1)</script> stays plain text.');
    expect(spec?.servers).toEqual([
      { url: 'https://api.example.com/v2', description: 'Production' },
      { url: 'http://localhost:8080', description: null },
    ]);
    expect(spec?.tags.map((group) => group.tag)).toEqual(['orders', null]);

    const list = operation(spec, 'get /orders');
    expect(list.parameters.map((p) => p.name)).toEqual(['limit', 'X-Request-Id']);
    expect(list.parameters[0]?.schema).toMatchObject({ type: 'integer', example: '20' });
    expect(list.parameters[1]?.example).toBe('"3fa85f64-5717-4562-b3fc-2c963f66afa6"');
    const ok = list.responses.find((r) => r.status === '200')?.contents[0];
    expect(ok?.schema?.items?.refName).toBe('Order');
    expect(ok?.example).toContain('"note": null');
    const error = list.responses.find((r) => r.status === 'default');
    expect(error?.description).toBe('Something went wrong');

    const order = ok?.schema?.items;
    expect(property(order, 'note').nullable).toBe(true);
    expect(property(order, 'status').composition?.kind).toBe('oneOf');
    expect(property(order, 'default').type).toBe('boolean');
    expect(order?.properties.find((p) => p.name === 'id')?.required).toBe(true);

    const create = operation(spec, 'post /orders');
    expect(create.requestBody).toMatchObject({ required: true });
    expect(create.requestBody?.contents[0]?.example).toContain('"note": "first"');
    expect(create.security).toEqual(['bearer']);
    expect(operation(spec, 'get /ping').responses[0]?.contents[0]?.mediaType).toBe('text/plain');
  });

  it('reads an OpenAPI 3.1 spec', async () => {
    const { spec } = await parse(fixture('openapi-3.1.json'));
    expect(spec?.format).toBe('openapi-3.1');
    const event = operation(spec, 'get /events/{id}').responses[0]?.contents[0]?.schema;
    expect(event?.refName).toBe('Event');
    expect(property(event, 'score')).toMatchObject({
      type: 'integer | null',
      nullable: true,
      example: '5',
    });
  });

  it('marks cycles and survives a $ref that points at itself', async () => {
    const { spec } = await parse(fixture('cyclic.yaml'));
    const node = operation(spec, 'get /nodes').responses[0]?.contents[0]?.schema;
    expect(node?.refName).toBe('Node');
    expect(property(node, 'children').items).toMatchObject({
      refName: 'Node',
      cycle: true,
      properties: [],
    });
    const person = operation(spec, 'get /people').responses[0]?.contents[0]?.schema;
    expect(property(property(person, 'employer'), 'owner')).toMatchObject({
      refName: 'Person',
      cycle: true,
    });
    expect(spec?.warnings.map((w) => w.message)).toContainEqual(
      expect.stringContaining('$ref loop'),
    );
  });

  it('never follows local file refs and names them in warnings', async () => {
    const { spec, fetched } = await parse(fixture('local-refs.yaml'));
    expect(fetched).toEqual([]);
    const messages = spec?.warnings.map((w) => w.message).join('\n');
    for (const ref of ['file:///etc/passwd', './x.yaml', '../secret.json#/a', '/etc/hosts']) {
      expect(messages).toContain(`local file, ${ref}`);
    }
    const schema = operation(spec, 'get /secret').responses[0]?.contents[0]?.schema;
    expect(property(schema, 'passwd')).toMatchObject({
      refName: 'file:///etc/passwd',
      properties: [],
    });
  });

  it('refuses file refs in a spec from a URL and treats relative ones as remote', async () => {
    const { error, fetched } = await parse(fixture('local-refs.yaml'), {
      baseUrl: 'https://specs.example.com/api/spec.yaml',
    });
    expect(fetched).toEqual([]);
    expect(error).toEqual({ code: 'spec-needs-consent', origins: ['https://specs.example.com'] });
  });

  it('stops with spec-needs-consent naming every remote origin not allowed', async () => {
    const { error, fetched } = await parse(fixture('remote-refs.yaml'));
    expect(fetched).toEqual([]);
    expect(error).toEqual({
      code: 'spec-needs-consent',
      origins: ['https://other.example.org', 'https://schemas.example.com'],
    });
  });

  it('fetches allowed origins through main and still asks for the rest', async () => {
    const { error, fetched } = await parse(fixture('remote-refs.yaml'), {
      allowedOrigins: ['https://schemas.example.com'],
      fetch: (url) => ({
        ok: true,
        text: 'Pet: { $ref: "https://third.example.net/x.json" }',
        finalUrl: url,
      }),
    });
    expect(fetched).toEqual(['https://schemas.example.com/common.yaml']);
    expect(error).toEqual({
      code: 'spec-needs-consent',
      origins: ['https://other.example.org', 'https://third.example.net'],
    });
  });

  it('resolves allowed remote refs, relative to where each document ended up', async () => {
    const documents: Record<string, string> = {
      'https://schemas.example.com/common.yaml':
        'Pet:\n  type: object\n  properties:\n    owner: { $ref: "people.yaml#/Owner" }',
      'https://schemas.example.com/v2/people.yaml': 'Owner: { type: object, title: Owner }',
      'https://other.example.org/errors.json': '{"Error": {"type": "string"}}',
    };
    const { spec, fetched } = await parse(fixture('remote-refs.yaml'), {
      baseUrl: 'https://specs.example.com/api.yaml',
      allowedOrigins: ['https://schemas.example.com', 'https://other.example.org'],
      fetch: (url) => {
        const finalUrl =
          url === 'https://schemas.example.com/common.yaml'
            ? 'https://schemas.example.com/v2/common.yaml'
            : url;
        const text = documents[url] ?? documents[finalUrl];
        return text === undefined
          ? { ok: false, error: { code: 'network', message: 'not found' } }
          : { ok: true, text, finalUrl };
      },
    });
    expect(fetched).toEqual([
      'https://schemas.example.com/common.yaml',
      'https://other.example.org/errors.json',
      'https://schemas.example.com/v2/people.yaml',
    ]);
    expect(spec?.remote).toBe(true);
    const pets = operation(spec, 'get /pets').responses;
    expect(pets[0]?.contents[0]?.schema?.refName).toBe('Pet');
    expect(property(pets[0]?.contents[0]?.schema, 'owner')).toMatchObject({
      refName: 'Owner',
      title: 'Owner',
    });
    expect(pets[1]?.contents[0]?.schema).toMatchObject({ refName: 'Error', type: 'string' });
  });

  it('adds the origin of a redirect main refused to the consent list', async () => {
    const { error } = await parse(fixture('remote-refs.yaml'), {
      allowedOrigins: ['https://schemas.example.com', 'https://other.example.org'],
      fetch: (url) =>
        url.startsWith('https://schemas')
          ? {
              ok: false,
              error: { code: 'spec-needs-consent', origins: ['http://169.254.169.254'] },
            }
          : { ok: true, text: '{}', finalUrl: url },
    });
    expect(error).toEqual({ code: 'spec-needs-consent', origins: ['http://169.254.169.254'] });
  });

  it('shows the spec with a warning when a remote document fails', async () => {
    const { spec } = await parse(fixture('remote-refs.yaml'), {
      allowedOrigins: ['https://schemas.example.com', 'https://other.example.org'],
    });
    const messages = spec?.warnings.map((w) => w.message) ?? [];
    expect(messages).toContain('Could not fetch https://schemas.example.com/common.yaml (network)');
    expect(messages).toContainEqual(expect.stringContaining('Unresolved $ref'));
  });

  it('fails a YAML alias bomb on the alias budget', async () => {
    const { error } = await parse(fixture('alias-bomb.yaml'));
    expect(error).toEqual({ code: 'spec-too-large', what: 'aliases', limit: 100 });
  });
});

describe('SpecHostService limits and errors', () => {
  it('fails past the node budget', async () => {
    const text = `{"openapi":"3.0.0","info":{"title":"t","version":"1"},"paths":{},"x-big":[${'0,'.repeat(1_000_000)}0]}`;
    expect((await parse(text)).error).toEqual({
      code: 'spec-too-large',
      what: 'nodes',
      limit: 1_000_000,
    });
  });

  it('fails past the text size', async () => {
    const text = `openapi: 3.0.0\nx: "${'a'.repeat(10 * 1024 * 1024)}"`;
    expect((await parse(text)).error).toEqual({
      code: 'spec-too-large',
      what: 'document',
      limit: 10 * 1024 * 1024,
    });
  });

  it('fails on a document that contains itself', async () => {
    const { error } = await parse('openapi: 3.0.0\nx: &a [*a]');
    expect(error).toMatchObject({ code: 'parse-error', message: 'The document contains itself' });
  });

  it('reports parse errors with a line', async () => {
    expect((await parse('openapi: 3.0.0\npaths: [1, 2\nx: y')).error).toMatchObject({
      code: 'parse-error',
    });
    expect((await parse('{"openapi": "3.0.0",\n"paths": }')).error).toMatchObject({
      code: 'parse-error',
    });
  });

  it('refuses a document that is not a spec', async () => {
    expect((await parse('name: not a spec')).error).toEqual({
      code: 'parse-error',
      message: 'Not a Swagger 2.0 or OpenAPI 3.0 or 3.1 document',
      line: null,
    });
    expect((await parse('openapi: 4.0.0')).error?.code).toBe('parse-error');
  });

  it('turns schema validation problems into warnings', async () => {
    const { spec } = await parse(
      'openapi: 3.0.0\ninfo: { title: No version }\npaths:\n  /a:\n    get:\n      responses: { "200": { description: ok } }',
    );
    expect(spec?.title).toBe('No version');
    expect(spec?.warnings.map((w) => w.message)).toContainEqual(expect.stringContaining('version'));
  });

  it('cuts schemas at the depth limit', async () => {
    let schema = '{"type": "string"}';
    for (let i = 0; i < 12; i += 1) schema = `{"type": "object", "properties": {"p": ${schema}}}`;
    const text = `{"openapi": "3.0.0", "info": {"title": "t", "version": "1"}, "paths": {"/a": {"get": {"responses": {"200": {"description": "d", "content": {"application/json": {"schema": ${schema}}}}}}}}}`;
    const { spec } = await parse(text);
    let node = operation(spec, 'get /a').responses[0]?.contents[0]?.schema;
    let levels = 1;
    while (node && node.properties.length > 0) {
      node = node.properties[0]?.schema;
      levels += 1;
    }
    expect(levels).toBe(8);
    expect(node?.truncated).toBe(true);
    expect(spec?.truncated).toBe(true);
  });

  it('keeps at most 5000 operations', async () => {
    const paths: Record<string, unknown> = {};
    for (let i = 0; i < 5001; i += 1)
      paths[`/p${i}`] = { get: { responses: { '200': { description: 'd' } } } };
    const text = JSON.stringify({ openapi: '3.0.0', info: { title: 't', version: '1' }, paths });
    const { spec } = await parse(text);
    expect(spec?.tags[0]?.operations).toHaveLength(5000);
    expect(spec?.truncated).toBe(true);
    expect(spec?.warnings.map((w) => w.message)).toContain(
      'Only the first 5000 operations are shown',
    );
  });

  it('fails past 50 remote documents', async () => {
    const properties = Object.fromEntries(
      Array.from({ length: 51 }, (_, i) => [`p${i}`, { $ref: `https://s.example.com/d${i}.json` }]),
    );
    const text = JSON.stringify({
      openapi: '3.0.0',
      info: { title: 't', version: '1' },
      paths: {},
      components: { schemas: { A: { properties } } },
    });
    const { error, fetched } = await parse(text, {
      allowedOrigins: ['https://s.example.com'],
      fetch: (url) => ({ ok: true, text: '{}', finalUrl: url }),
    });
    expect(fetched).toHaveLength(50);
    expect(error).toEqual({ code: 'spec-too-large', what: 'documents', limit: 50 });
  });

  it('fails past 25 MB of remote documents in all', async () => {
    const big = `{"x": "${'a'.repeat(9 * 1024 * 1024)}"}`;
    const properties = Object.fromEntries(
      Array.from({ length: 3 }, (_, i) => [`p${i}`, { $ref: `https://s.example.com/d${i}.json` }]),
    );
    const text = JSON.stringify({
      openapi: '3.0.0',
      info: { title: 't', version: '1' },
      paths: {},
      components: { schemas: { A: { properties } } },
    });
    const { error } = await parse(text, {
      allowedOrigins: ['https://s.example.com'],
      fetch: (url) => ({ ok: true, text: big, finalUrl: url }),
    });
    expect(error).toEqual({ code: 'spec-too-large', what: 'total', limit: 25 * 1024 * 1024 });
  });

  it('keeps nothing between jobs and ignores late fetch results', async () => {
    const events: SpecHostEvent[] = [];
    const service = new SpecHostService((event) => events.push(event));
    const text = fixture('openapi-3.0.yaml');
    await service.parse({ type: 'parse', jobId: 'a', text, baseUrl: null, allowedOrigins: [] });
    service.handle({
      type: 'fetch:result',
      fetchId: 'unknown',
      result: { ok: true, text: '{}', finalUrl: 'https://x.example/' },
    });
    await service.parse({ type: 'parse', jobId: 'b', text, baseUrl: null, allowedOrigins: [] });
    const [first, second] = events;
    expect(first?.type).toBe('done');
    expect(second?.type).toBe('done');
    if (first?.type === 'done' && second?.type === 'done') expect(second.spec).toEqual(first.spec);
  });
});
