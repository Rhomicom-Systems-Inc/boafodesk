// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeApi, flush, translate } from './fake-api';
import { EnvironmentsEditor } from './environments-editor';
import { buttonByText, setValue } from './test-helpers';

const COLLECTION = '11111111-1111-4111-8111-111111111111';
const VALUE = 'vault-only-value-123456';

async function setup(secrets: string[] = []) {
  const api = new FakeApi();
  api.handle('api:environments:get', () => ({
    version: 1,
    environments: [
      { id: 'dev', name: 'Dev', variables: [{ name: 'host', value: 'api.example.com' }], secrets },
    ],
  }));
  api.handle('api:secret:list', () => ({
    secrets: secrets.map((name) => ({ name, origins: [] })),
  }));
  api.handle('api:secret:set', () => undefined);
  api.handle('api:secret:delete', () => undefined);
  api.handle('api:environments:save', () => ({ saved: true, findings: [] }));
  const onSaved = vi.fn();
  const editor = new EnvironmentsEditor({ api, t: translate, onSaved });
  document.body.append(editor.element);
  await editor.open(COLLECTION);
  await flush();
  return { api, editor, onSaved, element: editor.element };
}

afterEach(() => document.body.replaceChildren());

describe('environments editor', () => {
  it('saves plain variables in the file and secret names only', async () => {
    const { api, element, onSaved } = await setup(['token']);
    const input = element.querySelector<HTMLInputElement>('input[type="password"]')!;
    setValue(input, VALUE);
    buttonByText(input.parentElement!, 'secretSave').click();
    await flush();
    expect(api.requests('api:secret:set')).toEqual([
      {
        scope: { kind: 'collection', collectionId: COLLECTION, environmentId: 'dev' },
        name: 'token',
        value: VALUE,
      },
    ]);
    expect(input.value).toBe('');

    buttonByText(element, 'envSave').click();
    await flush();
    const [saved] = api.requests('api:environments:save');
    expect(saved?.allowTokens).toBe(false);
    expect(saved?.environments.environments[0]).toMatchObject({
      variables: [{ name: 'host', value: 'api.example.com' }],
      secrets: ['token'],
    });
    expect(JSON.stringify(api.requests('api:environments:save'))).not.toContain(VALUE);
    expect(onSaved).toHaveBeenCalled();
  });

  it('shows token findings and saves anyway only after the explicit button', async () => {
    const { api, element } = await setup();
    api.handle('api:environments:save', (request) =>
      request.allowTokens
        ? { saved: true, findings: [] }
        : { saved: false, findings: [{ where: 'variable', name: 'host', reason: 'jwt' }] },
    );
    buttonByText(element, 'envSave').click();
    await flush();
    expect(element.textContent).toContain('envTokensFound');
    buttonByText(element, 'saveAnyway').click();
    await flush();
    expect(api.requests('api:environments:save').map((r) => r.allowTokens)).toEqual([false, true]);
    expect(element.textContent).not.toContain('envTokensFound');
  });

  it('rejects a bad secret name and deletes a secret through the vault', async () => {
    const { api, element } = await setup(['token']);
    const name = element.querySelector<HTMLInputElement>('input[aria-label="envNewSecretName"]')!;
    setValue(name, 'not a name!');
    buttonByText(element, 'envAddSecret').click();
    expect(element.textContent).toContain('envBadSecretName');
    buttonByText(element, 'envRemoveSecret').click();
    await flush();
    expect(api.requests('api:secret:delete')).toEqual([
      {
        scope: { kind: 'collection', collectionId: COLLECTION, environmentId: 'dev' },
        name: 'token',
      },
    ]);
  });
});
