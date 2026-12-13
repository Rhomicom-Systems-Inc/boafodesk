import { describe, expect, it, vi } from 'vitest';
import { unavailableWorkbenchServices, type ActiveTab } from '@boafodesk/contracts';
import { FakeApi } from './fake-api';
import { openDashboardAtStartup, openDashboardCommand } from './startup';

const tab = (tabId: string, kindId: string): ActiveTab => ({
  tabId,
  kindId,
  title: kindId,
  instance: null,
});

function setup(tabs: ActiveTab[], openDashboard: boolean) {
  const api = new FakeApi();
  api.handle('speed:startup', () => ({ openDashboard }));
  const order: string[] = [];
  const opened: { kind: string; init: unknown; options: unknown }[] = [];
  const focused: string[] = [];
  const services = unavailableWorkbenchServices({
    whenRestored: () => {
      order.push('restored');
      return Promise.resolve();
    },
    listTabs: () => tabs,
    openTab: (kind, init, options) => {
      opened.push({ kind, init, options });
      return 'new-tab';
    },
    focusTab: (id) => void focused.push(id),
  });
  return { api, services, order, opened, focused };
}

describe('openDashboardAtStartup', () => {
  it('waits for restore, then opens the dashboard first and focuses it', async () => {
    const { api, services, order, opened, focused } = setup([], true);
    await openDashboardAtStartup(services, api);
    expect(order).toEqual(['restored']);
    expect(api.requests('speed:startup')).toHaveLength(1);
    expect(opened).toEqual([{ kind: 'dashboard', init: undefined, options: { first: true } }]);
    expect(focused).toEqual(['new-tab']);
  });

  it('opens the dashboard behind tabs the window already has, without focusing it', async () => {
    const { api, services, opened, focused } = setup([tab('a', 'terminal')], true);
    await openDashboardAtStartup(services, api);
    expect(opened).toEqual([
      { kind: 'dashboard', init: undefined, options: { first: true, background: true } },
    ]);
    expect(focused).toEqual([]);
  });

  it('leaves a restored dashboard tab and the active tab alone', async () => {
    const { api, services, opened, focused } = setup(
      [tab('d1', 'dashboard'), tab('a', 'terminal')],
      true,
    );
    await openDashboardAtStartup(services, api);
    expect(opened).toEqual([]);
    expect(focused).toEqual([]);
  });

  it('does nothing when main says no', async () => {
    const { api, services, opened, focused } = setup([], false);
    await openDashboardAtStartup(services, api);
    expect(opened).toEqual([]);
    expect(focused).toEqual([]);
  });

  it('logs and does not throw when the call fails', async () => {
    const { api, services } = setup([], true);
    api.handle('speed:startup', () => {
      throw new Error('boom');
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(openDashboardAtStartup(services, api)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe('openDashboardCommand', () => {
  it('has the documented id and opens or focuses a dashboard', () => {
    expect(openDashboardCommand.id).toBe('speed.openDashboard');
    const { services, opened, focused } = setup([], true);
    void openDashboardCommand.run(services);
    expect(opened).toEqual([{ kind: 'dashboard', init: undefined, options: {} }]);
    expect(focused).toEqual(['new-tab']);
    const existing = setup([tab('d1', 'dashboard')], true);
    void openDashboardCommand.run(existing.services);
    expect(existing.focused).toEqual(['d1']);
  });
});
