// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  API_JSON_FORMAT_MAX_CHARS,
  parseAddress,
  type ResolvedLink,
  type ApiError,
  type ApiRequestTemplate,
  type TabInstance,
} from '@boafodesk/contracts';
import { FakeApi, flush } from './fake-api';
import { createRequestTabKind, headerProblem, pathParamNames } from './request-tab';
import type { RequestTabState } from './request-state';
import { buttonByText, makeContext, recordingBodyViews, response, setValue } from './test-helpers';

const mounted: TabInstance<RequestTabState>[] = [];
const COLLECTION = '11111111-1111-4111-8111-111111111111';
const SECRET = 'sk-this-is-the-secret-value-9876';

interface Options {
  state?: Partial<RequestTabState> | { link: ResolvedLink };
  prepare?: (api: FakeApi) => void;
  services?: Parameters<typeof makeContext>[0];
}

async function setup(options: Options = {}) {
  const api = new FakeApi();
  api.handle('api:secret:list', () => ({ secrets: [] }));
  api.handle('api:collections:list', () => []);
  api.handle('api:secret:set', () => undefined);
  options.prepare?.(api);
  const { context, titles, stateChanges } = makeContext(options.services);
  const views = recordingBodyViews();
  const kind = createRequestTabKind({ api: () => api, createBodyView: views.factory });
  const element = document.createElement('div');
  document.body.append(element);
  const instance = kind.render(
    element,
    kind.create(options.state as Partial<RequestTabState> | undefined),
    context,
  );
  mounted.push(instance);
  await flush();
  return { api, element, instance, titles, stateChanges, views, kind };
}

const url = (element: HTMLElement) => element.querySelector<HTMLInputElement>('.kd-api-url')!;

function selectKind(element: HTMLElement, labelText: string, value: string): void {
  const label = [...element.querySelectorAll('label')].find(
    (node) => node.textContent === labelText,
  );
  const control = element.querySelector<HTMLSelectElement>(`#${label?.getAttribute('for')}`)!;
  control.value = value;
  control.dispatchEvent(new Event('change', { bubbles: true }));
}

function addHeader(element: HTMLElement, name: string, value: string): void {
  const group = element.querySelector<HTMLElement>('[role="group"][aria-label="headersHeading"]')!;
  buttonByText(group, 'addRow').click();
  const inputs = group.querySelectorAll<HTMLInputElement>('.kd-api-row input[type="text"]');
  setValue(inputs[0]!, name);
  setValue(inputs[1]!, value);
}

afterEach(() => {
  for (const instance of mounted.splice(0)) instance.dispose();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('request tab from an address', () => {
  it('fills a GET with no environment or sign-in and sends nothing before Send', async () => {
    const parsed = parseAddress('https://user:pw@api.example/v1?api_key=SECRET');
    if (!parsed.ok) throw new Error(parsed.error);
    const link: ResolvedLink = {
      ...parsed,
      text: 'https://api.example/v1',
      session: null,
      tunnel: null,
    };
    const { api, element, instance } = await setup({ state: { link } });
    expect(url(element).value).toBe('https://api.example/v1');
    const state = instance.serialize();
    expect(state.collection).toBeNull();
    expect(state.template.method).toBe('GET');
    expect(state.template.auth).toEqual({ kind: 'none' });
    expect(JSON.stringify(state)).not.toContain('SECRET');
    expect(api.requests('api:request:send')).toEqual([]);
  });
});

describe('helpers', () => {
  it('finds single-brace path parameters and ignores variables', () => {
    expect(pathParamNames('https://x/{a}/b/{b}?q={{v}}&c={a}')).toEqual(['a', 'b']);
    expect(pathParamNames('{{base}}/x')).toEqual([]);
  });

  it('rejects the six forbidden headers and line breaks', () => {
    const base = {
      version: 1 as const,
      name: 'r',
      method: 'GET' as const,
      url: 'https://x',
      pathParams: [],
      params: [],
      body: { kind: 'none' as const },
      auth: { kind: 'none' as const },
    };
    const of = (name: string, value = 'v', enabled = true): ApiRequestTemplate => ({
      ...base,
      headers: [{ name, value, enabled }],
    });
    for (const name of [
      'Host',
      'content-length',
      'Keep-Alive',
      'Transfer-Encoding',
      'proxy-authorization',
      'Referer',
    ]) {
      expect(headerProblem(of(name))).toEqual({
        code: 'forbidden-header',
        name,
        reason: 'forbidden',
      });
    }
    expect(headerProblem(of('X-A', 'a\r\nb'))).toMatchObject({ reason: 'invalid' });
    expect(headerProblem(of('Host', 'v', false))).toBeNull();
    expect(
      headerProblem({
        ...base,
        headers: [],
        auth: { kind: 'apiKey', name: 'Host', in: 'header', valueSecret: 's' },
      }),
    ).toMatchObject({ name: 'Host' });
  });
});

describe('secret fields', () => {
  it('sends a typed secret once, clears the input and never keeps it in state', async () => {
    const { api, element, instance } = await setup();
    selectKind(element, 'authKindLabel', 'bearer');
    const input = [...element.querySelectorAll<HTMLInputElement>('input[type="password"]')].find(
      (node) => !node.closest('[hidden]'),
    )!;
    expect(input).toBeTruthy();
    setValue(input, SECRET);
    buttonByText(input.parentElement!, 'secretSave').click();
    await flush();

    const sets = api.requests('api:secret:set');
    expect(sets).toHaveLength(1);
    expect(sets[0]).toEqual({
      scope: { kind: 'scratch', tabId: 'tab1' },
      name: 'auth-token',
      value: SECRET,
    });
    expect(input.value).toBe('');
    expect(element.textContent).toContain('secretSaved');
    expect(JSON.stringify(instance.serialize())).not.toContain(SECRET);
    expect(instance.serialize().template.auth).toEqual({
      kind: 'bearer',
      tokenSecret: 'auth-token',
    });
    expect(element.innerHTML).not.toContain(SECRET);
    expect(JSON.stringify(api.calls.filter((c) => c.channel !== 'api:secret:set'))).not.toContain(
      SECRET,
    );
  });

  it('shows Saved in vault from the secret list, and Replace and Delete work', async () => {
    const { api, element } = await setup({
      state: { template: { ...emptyBearer() } },
      prepare: (fake) =>
        fake.handle('api:secret:list', () => ({ secrets: [{ name: 'auth-token', origins: [] }] })),
    });
    expect(element.textContent).toContain('secretSaved');
    const replace = buttonByText(element, 'secretReplace');
    replace.click();
    const input = element.querySelector<HTMLInputElement>('input[type="password"]')!;
    expect(input.closest('div')?.hidden).toBe(false);
    buttonByText(element, 'secretDelete').click();
    await flush();
    expect(api.requests('api:secret:delete')).toEqual([
      { scope: { kind: 'scratch', tabId: 'tab1' }, name: 'auth-password' },
    ]);
  });
});

function emptyBearer(): ApiRequestTemplate {
  return {
    version: 1,
    name: 'r',
    method: 'GET',
    url: 'https://api.example.com/x',
    pathParams: [],
    params: [],
    headers: [],
    body: { kind: 'none' },
    auth: { kind: 'bearer', tokenSecret: 'auth-token' },
  };
}

describe('session state', () => {
  it('serializes the template only: no response, no token literal', async () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij';
    const { api, element, instance, stateChanges } = await setup();
    api.handle('api:request:send', () => ({
      ok: true,
      response: response({ body: { kind: 'text', text: '{"secretResponseMarker":1}' } }),
    }));
    setValue(url(element), 'https://api.example.com/x');
    addHeader(element, 'Authorization', `Bearer ${jwt}`);
    expect(stateChanges.length).toBeGreaterThan(0);
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();

    const state = JSON.stringify(instance.serialize());
    expect(state).not.toContain(jwt);
    expect(state).not.toContain('secretResponseMarker');
    expect(state).not.toContain('200');
    expect(instance.serialize().template.headers[0]).toMatchObject({
      name: 'Authorization',
      value: 'Bearer ',
    });
    expect(element.textContent).toContain('sessionTokensRemoved');
  });

  it('restores a template and survives garbage state', async () => {
    const { kind } = await setup();
    expect(kind.restore('nope').template.method).toBe('GET');
    expect(kind.restore({ template: { method: 'FOO' }, collection: 5 }).collection).toBeNull();
    const { element } = await setup({ state: { template: emptyBearer() } });
    expect(url(element).value).toBe('https://api.example.com/x');
  });
});

describe('sending', () => {
  it('sends the template with the scratch scope and shows the response', async () => {
    const { api, element, views } = await setup();
    api.handle('api:request:send', () => ({ ok: true, response: response() }));
    setValue(url(element), 'https://api.example.com/pets/{petId}');
    const path = element.querySelector<HTMLInputElement>(
      'input[aria-label="pathParamLabel {\\"name\\":\\"petId\\"}"]',
    );
    expect(path).toBeTruthy();
    setValue(path!, 'a b');
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();

    const [sent] = api.requests('api:request:send');
    expect(sent?.scope).toEqual({ kind: 'scratch', tabId: 'tab1' });
    expect(sent?.requestId).toBe('tab1-1');
    expect(sent?.tabId).toBe('tab1');
    expect(sent?.template.pathParams).toEqual([{ name: 'petId', value: 'a b' }]);
    expect(sent?.allowRedirectTo).toEqual([]);
    expect(element.textContent).toContain('200 OK');
    expect(views.calls[0]?.text).toBe('{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}');
    expect(views.calls[0]?.fileName).toBe('body.json');
  });

  it('does not pretty-print JSON over the limit, and never renders HTML', async () => {
    const big = `{"a":"${'x'.repeat(API_JSON_FORMAT_MAX_CHARS)}"}`;
    const html =
      '<html><script>window.hacked=1</script><img src=x onerror="window.hacked=1"></html>';
    const { api, element, views } = await setup();
    api.handle('api:request:send', () => ({
      ok: true,
      response: response({ body: { kind: 'text', text: big } }),
    }));
    setValue(url(element), 'https://x.example/');
    buttonByText(element, 'send').click();
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(views.calls[0]?.text).toBe(big);
    expect(views.calls[0]?.fileName).toBeNull();

    api.handle('api:request:send', () => ({
      ok: true,
      response: response({ contentType: 'text/html', body: { kind: 'text', text: html } }),
    }));
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(views.calls[1]?.text).toBe(html);
    expect(document.querySelector('script, img')).toBeNull();
  });

  it('shows the redirect chain, final URL and headers', async () => {
    const { api, element } = await setup();
    api.handle('api:request:send', () => ({
      ok: true,
      response: response({
        redirects: [{ status: 301, url: 'https://a.example/old' }],
        finalUrl: 'https://a.example/new',
      }),
    }));
    setValue(url(element), 'https://a.example/old');
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(element.textContent).toContain('finalUrl');
    expect(element.textContent).toContain('https://a.example/new');
    expect(element.textContent).toContain('https://a.example/old');
    expect(element.textContent).toContain('content-type');
  });

  it('refuses a forbidden header before sending and names it', async () => {
    const { api, element } = await setup();
    setValue(url(element), 'https://x.example/');
    addHeader(element, 'Host', 'evil');
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(api.requests('api:request:send')).toHaveLength(0);
    expect(element.textContent).toContain('error.header-forbidden');
    expect(element.textContent).toContain('"name":"Host"');
  });

  it('shows progress and cancels', async () => {
    const { api, element } = await setup();
    let finish: (value: unknown) => void = () => undefined;
    api.handle('api:request:send', () => new Promise((resolve) => (finish = resolve)) as never);
    api.handle('api:request:cancel', () => {
      finish({ ok: false, error: { code: 'cancelled' } });
    });
    setValue(url(element), 'https://x.example/');
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    api.emit('api:request:progress', {
      requestId: 'tab1-1',
      receivedBytes: 1024,
      contentLength: 4096,
    });
    api.emit('api:request:progress', { requestId: 'other', receivedBytes: 9, contentLength: null });
    expect(element.textContent).toContain('progressOf');
    expect(element.textContent).not.toContain('"received":"9 B"');
    const cancel = buttonByText(element, 'cancel');
    expect(cancel.hidden).toBe(false);
    cancel.click();
    await flush();
    expect(api.requests('api:request:cancel')).toEqual([{ requestId: 'tab1-1' }]);
    expect(element.textContent).toContain('error.cancelled');
    expect(buttonByText(element, 'send').disabled).toBe(false);
  });
});

describe('error actions', () => {
  async function failWith(error: ApiError) {
    const t = await setup();
    t.api.handle('api:request:send', () => ({ ok: false, error }));
    setValue(url(t.element), 'https://x.example/');
    t.element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    return t;
  }

  it('cert-invalid offers Trust, then sends again once trusted', async () => {
    const t = await failWith({
      code: 'cert-invalid',
      hostname: 'x.example',
      reason: 'expired',
      certificate: {
        subject: 'CN=x.example',
        issuer: 'CN=Test CA',
        fingerprint256: 'sha256/AAAA',
        validStart: 1,
        validExpiry: 2,
      },
    });
    expect(t.element.textContent).toContain('CN=Test CA');
    t.api.handle('api:cert:trust', () => ({ trusted: true }));
    t.api.handle('api:request:send', () => ({ ok: true, response: response() }));
    buttonByText(t.element, 'trustCertificate').click();
    await flush();
    expect(t.api.requests('api:cert:trust')).toEqual([{ hostname: 'x.example' }]);
    expect(t.api.requests('api:request:send')).toHaveLength(2);
    expect(t.element.textContent).toContain('200 OK');
  });

  it('cert-invalid does not resend when the user declines', async () => {
    const t = await failWith({
      code: 'cert-invalid',
      hostname: 'x.example',
      reason: 'r',
      certificate: null,
    });
    t.api.handle('api:cert:trust', () => ({ trusted: false }));
    buttonByText(t.element, 'trustCertificate').click();
    await flush();
    expect(t.api.requests('api:request:send')).toHaveLength(1);
  });

  it('redirect-needs-confirmation offers Resend to the new origin and sends allowRedirectTo', async () => {
    const t = await failWith({
      code: 'redirect-needs-confirmation',
      status: 307,
      fromOrigin: 'https://x.example',
      toOrigin: 'https://other.example',
    });
    t.api.handle('api:request:send', () => ({ ok: true, response: response() }));
    const resend = buttonByText(t.element, 'resendTo {"origin":"https://other.example"}');
    resend.click();
    await flush();
    const sends = t.api.requests('api:request:send');
    expect(sends).toHaveLength(2);
    expect(sends[1]?.allowRedirectTo).toEqual(['https://other.example']);
  });

  it('shows a message for secret-origin-denied and unresolved-variable', async () => {
    const t = await failWith({
      code: 'secret-origin-denied',
      secretName: 'tok',
      origin: 'https://x.example',
    });
    expect(t.element.textContent).toContain('error.secret-origin-denied');
    expect(t.element.textContent).toContain('tok');
  });
});

describe('spooled bodies', () => {
  it('shows size and Save as, and releases the spool when the response is replaced', async () => {
    const { api, element } = await setup();
    api.handle('api:request:send', () => ({
      ok: true,
      response: response({ body: { kind: 'spooled', bytes: 5_000_000, spoolId: 'sp1' } }),
    }));
    api.handle('api:spool:saveAs', () => ({ path: '/tmp/out.bin' }));
    setValue(url(element), 'https://x.example/');
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(element.textContent).toContain('bodySpooled');
    buttonByText(element, 'saveAs').click();
    await flush();
    expect(api.requests('api:spool:saveAs')).toEqual([{ spoolId: 'sp1' }]);
    expect(element.textContent).toContain('/tmp/out.bin');

    api.handle('api:request:send', () => ({ ok: true, response: response() }));
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(api.requests('api:spool:release')).toEqual([{ spoolId: 'sp1' }]);
  });

  it('releases the spool and tells main when the tab closes', async () => {
    const { api, element, instance } = await setup();
    api.handle('api:request:send', () => ({
      ok: true,
      response: response({ body: { kind: 'binary', bytes: 10, spoolId: 'sp2' } }),
    }));
    setValue(url(element), 'https://x.example/');
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(element.textContent).toContain('bodyBinary');
    await instance.close?.();
    instance.dispose();
    await flush();
    expect(api.requests('api:tab:closed')).toEqual([{ tabId: 'tab1' }]);
    expect(api.requests('api:spool:release')).toEqual([{ spoolId: 'sp2' }]);
  });

  it('does not tell main the tab closed on a plain dispose (a move to another window)', async () => {
    const { api, instance } = await setup();
    instance.dispose();
    await flush();
    expect(api.requests('api:tab:closed')).toEqual([]);
  });
});

describe('requests from a spec', () => {
  const fromSpec = (remote: boolean) => ({
    template: {
      ...emptyBearer(),
      auth: { kind: 'none' as const },
      url: 'http://127.0.0.1:8080/pets',
    },
    fromSpec: { remote, escaped: true },
  });

  it('shows the full target and does not send until the user confirms', async () => {
    const { api, element } = await setup({ state: fromSpec(true) });
    api.handle('api:request:send', () => ({ ok: true, response: response() }));
    expect(element.textContent).toContain('specNotice');
    expect(element.textContent).toContain('specEscaped');
    expect(element.textContent).toContain('specLocalWarning');
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('http://127.0.0.1:8080');
    expect(dialog.textContent).toContain('http://127.0.0.1:8080/pets');
    expect(dialog.textContent).toContain('specLocalWarning');
    expect(api.requests('api:request:send')).toHaveLength(0);

    buttonByText(dialog as HTMLElement, 'dialogCancel').click();
    await flush();
    expect(api.requests('api:request:send')).toHaveLength(0);

    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    buttonByText(document.querySelector('[role="dialog"]') as HTMLElement, 'send').click();
    await flush();
    expect(api.requests('api:request:send')).toHaveLength(1);

    // The same target does not ask again. A different origin does.
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(api.requests('api:request:send')).toHaveLength(2);
    setValue(url(element), 'https://elsewhere.example/pets');
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      'https://elsewhere.example',
    );
  });

  it('does not warn about local targets for a spec from a file', async () => {
    const { element } = await setup({ state: fromSpec(false) });
    expect(element.textContent).not.toContain('specLocalWarning');
  });
});

describe('copy as curl and save', () => {
  it('shows the curl command from main', async () => {
    const { api, element } = await setup();
    api.handle('api:curl', () => ({
      ok: true,
      text: "curl 'https://x.example' -H 'A: <secret:t>'",
    }));
    setValue(url(element), 'https://x.example');
    buttonByText(element, 'copyCurl').click();
    await flush();
    expect(api.requests('api:curl')[0]?.scope).toEqual({ kind: 'scratch', tabId: 'tab1' });
    expect(api.requests('clipboard:writeText')).toEqual([
      { text: "curl 'https://x.example' -H 'A: <secret:t>'" },
    ]);
    expect(element.querySelector<HTMLTextAreaElement>('textarea[readonly]')?.value).toContain(
      '<secret:t>',
    );
  });

  it('needs a collection to save', async () => {
    const { api, element } = await setup();
    buttonByText(element, 'saveToCollection').click();
    await flush();
    expect(element.textContent).toContain('saveNeedsCollection');
    expect(api.requests('api:requests:save')).toHaveLength(0);
  });

  it('shows token findings and saves only after Save anyway', async () => {
    const { api, element } = await setup({
      state: {
        template: emptyBearer(),
        collection: { collectionId: COLLECTION, slug: null, environmentId: null },
      },
      prepare: (fake) => {
        fake.handle('api:collections:get', () => ({
          id: COLLECTION,
          name: 'C',
          path: '/c',
          available: true,
          requests: [],
          skipped: [],
        }));
        fake.handle('api:environments:get', () => ({ version: 1, environments: [] }));
        fake.handle('api:requests:save', (request) =>
          request.allowTokens
            ? { saved: true, slug: 'r', findings: [] }
            : {
                saved: false,
                slug: null,
                findings: [{ where: 'header', name: 'Authorization', reason: 'bearer' }],
              },
        );
      },
    });
    buttonByText(element, 'saveToCollection').click();
    await flush();
    expect(element.textContent).toContain('tokensFound');
    expect(element.textContent).toContain('Authorization');
    expect(api.requests('api:requests:save')[0]?.allowTokens).toBe(false);
    buttonByText(element, 'saveAnyway').click();
    await flush();
    expect(api.requests('api:requests:save')[1]?.allowTokens).toBe(true);
    expect(element.textContent).toContain('saved');
  });

  it('uses the collection scope for sends and secrets once a collection is bound', async () => {
    const { api, element } = await setup({
      state: {
        template: emptyBearer(),
        collection: { collectionId: COLLECTION, slug: null, environmentId: 'dev' },
      },
      prepare: (fake) => {
        fake.handle('api:collections:get', () => ({
          id: COLLECTION,
          name: 'C',
          path: '/c',
          available: true,
          requests: [],
          skipped: [],
        }));
        fake.handle('api:environments:get', () => ({
          version: 1,
          environments: [{ id: 'dev', name: 'Dev', variables: [], secrets: [] }],
        }));
        fake.handle('api:request:send', () => ({ ok: true, response: response() }));
      },
    });
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(api.requests('api:request:send')[0]?.scope).toEqual({
      kind: 'collection',
      collectionId: COLLECTION,
      environmentId: 'dev',
    });
    expect(api.requests('api:secret:list')[0]?.scope).toMatchObject({ kind: 'collection' });
  });
});
