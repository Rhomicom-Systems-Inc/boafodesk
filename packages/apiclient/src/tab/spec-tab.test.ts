// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_REQUEST_TAB_KIND, type ApiSpecView, type TabInstance } from '@boafodesk/contracts';
import { FakeApi, flush } from './fake-api';
import { createSpecTabKind } from './spec-tab';
import type { SpecTabState } from './spec-state';
import { operation, schema, specView } from './spec-fixtures';
import { buttonByText, makeContext } from './test-helpers';

const mounted: TabInstance<SpecTabState>[] = [];
const URL_SOURCE = { kind: 'url', url: 'https://specs.example.com/pets.yaml' } as const;

interface Options {
  state?: Partial<SpecTabState>;
  spec?: ApiSpecView;
  open?: ReturnType<typeof vi.fn>;
}

async function setup(options: Options = {}) {
  const api = new FakeApi();
  api.handle('api:spec:openUrl', () => ({ ok: true, spec: options.spec ?? specView() }));
  api.handle('api:spec:openFile', () => ({
    path: '/home/me/pets.yaml',
    result: { ok: true, spec: options.spec ?? specView() },
  }));
  const openTab = options.open ?? vi.fn(() => 'new-tab');
  const focusTab = vi.fn();
  const { context } = makeContext({ openTab, focusTab } as never);
  const kind = createSpecTabKind({ api: () => api });
  const element = document.createElement('div');
  document.body.append(element);
  const instance = kind.render(element, kind.create(options.state), context);
  mounted.push(instance);
  await flush();
  return { api, element, instance, openTab, focusTab, kind };
}

async function load(element: HTMLElement): Promise<void> {
  buttonByText(element, 'specReload').click();
  await flush();
}

function openOperation(element: HTMLElement, key: string): HTMLDetailsElement {
  const details = element.querySelector<HTMLDetailsElement>(`[data-key="${key}"]`)!;
  details.open = true;
  details.dispatchEvent(new Event('toggle'));
  return details;
}

afterEach(() => {
  for (const instance of mounted.splice(0)) instance.dispose();
  document.body.replaceChildren();
});

describe('opening a spec', () => {
  it('opens a file through the native dialog and groups operations by tag', async () => {
    const { api, element } = await setup({
      spec: specView({
        tags: [
          { tag: 'pets', description: null, operations: [operation()] },
          {
            tag: null,
            description: null,
            operations: [operation({ key: 'get /health', path: '/health', summary: 'Health' })],
          },
        ],
      }),
    });
    buttonByText(element, 'specOpenFile').click();
    await flush();
    expect(api.requests('api:spec:openFile')).toEqual([{ path: null, allowedOrigins: [] }]);
    const headings = [...element.querySelectorAll('h3')].map((node) => node.textContent);
    expect(headings).toContain('pets');
    expect(headings).toContain('specUntagged');
    expect(element.textContent).toContain('/pets/{petId}');
    expect(element.textContent).toContain('Get a pet');
  });

  it('keeps only the source in the session state', async () => {
    const { instance, element } = await setup({ state: { source: URL_SOURCE } });
    await load(element);
    expect(instance.serialize()).toEqual({ source: URL_SOURCE, start: null });
    expect(JSON.stringify(instance.serialize())).not.toContain('Pet store');
  });

  it('drops a source URL that holds a token from the session state', async () => {
    const source = { kind: 'url', url: 'https://u:p@specs.example.com/pets.yaml' } as const;
    const { instance, element } = await setup({ state: { source } });
    await load(element);
    expect(instance.serialize().source).toBeNull();
  });

  it('does not load by itself on restore', async () => {
    const { api } = await setup({ state: { source: URL_SOURCE } });
    expect(api.requests('api:spec:openUrl')).toHaveLength(0);
  });

  it('shows an error message for a spec error', async () => {
    const { api, element } = await setup({ state: { source: URL_SOURCE } });
    api.handle('api:spec:openUrl', () => ({
      ok: false,
      error: { code: 'spec-timeout', afterMs: 5000 },
    }));
    await load(element);
    expect(element.querySelector('[role="alert"]')?.textContent).not.toBe('');
  });

  it('asks before following remote references, then reloads with the origins allowed', async () => {
    const { api, element } = await setup({ state: { source: URL_SOURCE } });
    api.handle('api:spec:openUrl', (request) =>
      (request.allowedOrigins ?? []).length === 0
        ? {
            ok: false,
            error: { code: 'spec-needs-consent', origins: ['https://refs.example.org'] },
          }
        : { ok: true, spec: specView() },
    );
    await load(element);
    expect(element.textContent).toContain('https://refs.example.org');
    expect(element.textContent).not.toContain('Pet store');
    buttonByText(element, 'consentAllow').click();
    await flush();
    expect(api.requests('api:spec:openUrl')[1]).toEqual({
      url: URL_SOURCE.url,
      allowedOrigins: ['https://refs.example.org'],
    });
    expect(element.textContent).toContain('Pet store');
  });

  it('does not reload when consent is declined', async () => {
    const { api, element } = await setup({ state: { source: URL_SOURCE } });
    api.handle('api:spec:openUrl', () => ({
      ok: false,
      error: { code: 'spec-needs-consent', origins: ['https://refs.example.org'] },
    }));
    await load(element);
    buttonByText(element, 'consentDecline').click();
    await flush();
    expect(api.requests('api:spec:openUrl')).toHaveLength(1);
    expect(element.textContent).toContain('consentDeclined');
  });

  it('shows warnings without hiding the operations', async () => {
    const { element } = await setup({
      state: { source: URL_SOURCE },
      spec: specView({
        warnings: [{ code: 'ref-unresolved', message: 'Missing #/x', pointer: '#/paths' }] as never,
      }),
    });
    await load(element);
    expect(element.textContent).toContain('specWarnings');
    expect(element.textContent).toContain('Missing #/x');
    expect(element.textContent).toContain('/pets/{petId}');
  });
});

describe('text only', () => {
  const payload =
    '<img src=x onerror="window.hacked=1"><script>window.hacked=1</script><b>bold</b>';

  it('never parses descriptions, summaries, examples or enum values as HTML', async () => {
    const op = operation({
      summary: payload,
      description: payload,
      parameters: [
        {
          name: 'q',
          in: 'query',
          required: false,
          deprecated: false,
          description: payload,
          schema: schema({ description: payload, enumValues: [payload] }),
          example: payload,
        },
      ],
      requestBody: {
        description: payload,
        required: true,
        contents: [
          {
            mediaType: 'application/json',
            schema: schema({ description: payload }),
            example: payload,
          },
        ],
      },
      responses: [{ status: '200', description: payload, contents: [] }],
    });
    const { element } = await setup({
      state: { source: URL_SOURCE },
      spec: specView({
        title: payload,
        description: payload,
        tags: [{ tag: payload, description: payload, operations: [op] }],
        servers: [{ url: 'https://api.example.com', description: payload }],
      }),
    });
    await load(element);
    openOperation(element, op.key);
    expect(element.textContent).toContain(payload);
    expect(element.querySelector('img, script, b')).toBeNull();
    expect(document.querySelector('img, script, b')).toBeNull();
  });

  it('marks cycles and truncated schemas', async () => {
    const op = operation({
      requestBody: {
        description: null,
        required: false,
        contents: [
          {
            mediaType: 'application/json',
            schema: schema({
              type: 'object',
              properties: [
                {
                  name: 'parent',
                  required: false,
                  schema: schema({ type: 'object', refName: 'Node', cycle: true }),
                },
                {
                  name: 'deep',
                  required: false,
                  schema: schema({ type: 'object', truncated: true }),
                },
              ],
            }),
            example: null,
          },
        ],
      },
    });
    const { element } = await setup({
      state: { source: URL_SOURCE },
      spec: specView({ tags: [{ tag: 'pets', description: null, operations: [op] }] }),
    });
    await load(element);
    openOperation(element, op.key);
    expect(element.textContent).toContain('schemaCycle');
    expect(element.textContent).toContain('schemaTruncated');
  });
});

describe('Try it', () => {
  async function tryIt(spec: ApiSpecView, key = spec.tags[0]!.operations[0]!.key) {
    const t = await setup({ state: { source: URL_SOURCE }, spec });
    await load(t.element);
    const details = openOperation(t.element, key);
    buttonByText(details, 'tryIt').click();
    const [kindId, init] = t.openTab.mock.calls[0] as [
      string,
      {
        template: { method: string; url: string };
        fromSpec: { remote: boolean; escaped: boolean };
        collection: unknown;
      },
    ];
    return { ...t, kindId, init };
  }

  it('opens a request tab from the operation and never sends', async () => {
    const { api, kindId, init, focusTab } = await tryIt(specView());
    expect(kindId).toBe(API_REQUEST_TAB_KIND);
    expect(init.template.method).toBe('GET');
    expect(init.template.url).toBe('https://api.example.com/v1/pets/{petId}');
    expect(init.collection).toBeNull();
    expect(init.fromSpec).toMatchObject({ remote: false });
    expect(focusTab).toHaveBeenCalledWith('new-tab');
    expect(api.requests('api:request:send')).toHaveLength(0);
  });

  it('escapes {{ in spec text so it cannot form a variable reference', async () => {
    const evil = operation({
      path: '/x/{{secret:token}}',
      key: 'get /x',
      parameters: [
        {
          name: 'q{{secret:token}}',
          in: 'query',
          required: true,
          deprecated: false,
          description: null,
          schema: schema(),
          example: '{{secret:token}}',
        },
      ],
      requestBody: {
        description: null,
        required: false,
        contents: [
          { mediaType: 'application/json', schema: schema(), example: '{"k":"{{secret:token}}"}' },
        ],
      },
    });
    const { init } = await tryIt(
      specView({
        servers: [{ url: 'https://api.example.com/{{base}}', description: null }],
        tags: [{ tag: 'a', description: null, operations: [evil] }],
      }),
    );
    expect(JSON.stringify(init.template)).not.toMatch(/(?<!\\)\{\{/);
    expect(init.fromSpec.escaped).toBe(true);
  });

  it('warns when a remote spec points at a local server, and still never sends', async () => {
    const spec = specView({
      remote: true,
      servers: [{ url: 'http://169.254.169.254/latest', description: null }],
    });
    const t = await setup({ state: { source: URL_SOURCE }, spec });
    await load(t.element);
    expect(t.element.textContent).toContain('serverLocalWarning');
    buttonByText(openOperation(t.element, spec.tags[0]!.operations[0]!.key), 'tryIt').click();
    const init = t.openTab.mock.calls[0]![1] as { fromSpec: { remote: boolean } };
    expect(init.fromSpec.remote).toBe(true);
    expect(t.api.requests('api:request:send')).toHaveLength(0);
  });

  it('does not warn about a local server in a spec from a file', async () => {
    const spec = specView({
      remote: false,
      servers: [{ url: 'http://localhost:3000', description: null }],
    });
    const t = await setup({ state: { source: URL_SOURCE }, spec });
    await load(t.element);
    expect(t.element.textContent).not.toContain('serverLocalWarning');
  });

  it('offers no Try it for TRACE', async () => {
    const trace = operation({ key: 'trace /x', method: 'trace', path: '/x' });
    const spec = specView({ tags: [{ tag: 'a', description: null, operations: [trace] }] });
    const t = await setup({ state: { source: URL_SOURCE }, spec });
    await load(t.element);
    const details = openOperation(t.element, trace.key);
    expect(buttonByText(details, 'tryIt').disabled).toBe(true);
  });
});
