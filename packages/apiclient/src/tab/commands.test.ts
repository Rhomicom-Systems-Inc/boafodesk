import { describe, expect, it, vi } from 'vitest';
import {
  API_REQUEST_TAB_KIND,
  API_SPEC_TAB_KIND,
  unavailableWorkbenchServices,
} from '@boafodesk/contracts';
import { FakeApi } from './fake-api';
import { createCommands } from './commands';

function run(id: string, api = new FakeApi()) {
  const openTab = vi.fn(() => 'tab9');
  const focusTab = vi.fn();
  const services = unavailableWorkbenchServices({ openTab, focusTab } as never);
  const command = createCommands(() => api).find((entry) => entry.id === id)!;
  return { done: Promise.resolve(command.run(services)), openTab, focusTab, api };
}

describe('commands', () => {
  it('has the five palette commands with translated titles', () => {
    const commands = createCommands(() => new FakeApi());
    expect(commands.map((c) => c.id)).toEqual([
      'apiclient.newRequest',
      'apiclient.newSpec',
      'apiclient.openSpecFile',
      'apiclient.openSpecUrl',
      'apiclient.openCollection',
    ]);
    for (const command of commands) expect(command.titleKey.startsWith('apiclient:')).toBe(true);
  });

  it('opens a request tab and a spec tab', async () => {
    const request = run('apiclient.newRequest');
    await request.done;
    expect(request.openTab).toHaveBeenCalledWith(API_REQUEST_TAB_KIND);
    expect(request.focusTab).toHaveBeenCalledWith('tab9');
    const spec = run('apiclient.newSpec');
    await spec.done;
    expect(spec.openTab).toHaveBeenCalledWith(API_SPEC_TAB_KIND);
    expect(spec.focusTab).toHaveBeenCalledWith('tab9');
    const file = run('apiclient.openSpecFile');
    await file.done;
    expect(file.openTab).toHaveBeenCalledWith(API_SPEC_TAB_KIND, { start: 'file' });
    const url = run('apiclient.openSpecUrl');
    await url.done;
    expect(url.openTab).toHaveBeenCalledWith(API_SPEC_TAB_KIND, { start: 'url' });
  });

  it('opens a request tab bound to the chosen collection, and nothing when the dialog is cancelled', async () => {
    const api = new FakeApi();
    api.handle(
      'api:collections:open',
      () => ({ id: '11111111-1111-4111-8111-111111111111' }) as never,
    );
    const chosen = run('apiclient.openCollection', api);
    await chosen.done;
    expect(chosen.openTab).toHaveBeenCalledWith(API_REQUEST_TAB_KIND, {
      collection: { collectionId: '11111111-1111-4111-8111-111111111111' },
    });
    const cancelled = new FakeApi();
    cancelled.handle('api:collections:open', () => null);
    const none = run('apiclient.openCollection', cancelled);
    await none.done;
    expect(none.openTab).not.toHaveBeenCalled();
  });
});
