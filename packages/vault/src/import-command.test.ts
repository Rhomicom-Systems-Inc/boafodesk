import { describe, expect, it, vi } from 'vitest';
import {
  unavailableWorkbenchServices,
  type ImportResult,
  type BoafodeskApi,
  type QuickPickOptions,
} from '@boafodesk/contracts';
import { importSessionsCommand, MAX_LISTED_SKIPS } from './import-command';

const detected = [
  { source: 'filezilla', location: '/home/me/.config/filezilla/sitemanager.xml', entries: 3 },
];

function setup(options: {
  detect?: unknown;
  run?: ImportResult | null | Error;
  choose?: (labels: string[]) => number | null;
}) {
  const calls: { channel: string; request: unknown }[] = [];
  const api = {
    invoke: vi.fn(async (channel: string, request?: unknown) => {
      calls.push({ channel, request });
      if (channel === 'import:detect') return options.detect ?? detected;
      if (channel === 'import:run') {
        if (options.run instanceof Error) throw options.run;
        return options.run ?? null;
      }
      return { response: 0 };
    }),
  } as unknown as BoafodeskApi;
  let labels: string[] = [];
  let details: (string | undefined)[] = [];
  let filterFn: QuickPickOptions<unknown>['items'] | null = null;
  const services = unavailableWorkbenchServices({
    translate: (key, values) => (values ? `${key} ${JSON.stringify(values)}` : key),
    showQuickPick: (async (pick: QuickPickOptions<unknown>) => {
      filterFn = pick.items;
      const items = await pick.items('');
      labels = items.map((item) => item.label);
      details = items.map((item) => item.detail);
      const index = options.choose ? options.choose(labels) : 0;
      return index === null ? null : items[index]?.value;
    }) as never,
  });
  const command = importSessionsCommand(() => api);
  return {
    calls,
    services,
    command,
    labels: () => labels,
    details: () => details,
    filter: (query: string) => filterFn?.(query),
  };
}

describe('Import sessions command', () => {
  it('is in the vault namespace', () => {
    expect(setup({}).command.titleKey).toBe('vault:importSessions');
  });

  it('offers detected sources with location in detail and a file choice for every format', async () => {
    const { command, services, labels, details, filter } = setup({ run: null });
    await command.run(services);
    expect(labels()).toEqual([
      'vault:importDetected {"name":"FileZilla","count":3}',
      'vault:importChooseFileZilla',
      'vault:importChoosePutty',
      'vault:importChooseMobaXterm',
      'vault:importChooseTabby',
    ]);
    expect(details()[0]).toBe('/home/me/.config/filezilla/sitemanager.xml');
    const byLocation = await filter('sitemanager.xml');
    expect(byLocation).toHaveLength(1);
    expect(byLocation?.[0]?.detail).toBe('/home/me/.config/filezilla/sitemanager.xml');
  });

  it('runs the detected file and shows the counts and skipped list', async () => {
    const result: ImportResult = {
      sshProfiles: 2,
      transferSites: 1,
      secrets: 1,
      skipped: [{ name: 'Old', reason: 'The telnet protocol is not supported.' }],
    };
    const { command, services, calls } = setup({ run: result });
    await command.run(services);
    expect(calls[1]).toEqual({
      channel: 'import:run',
      request: { source: 'filezilla', file: 'default' },
    });
    const dialog = calls[2]!.request as { message: string; detail: string; type: string };
    expect(calls[2]!.channel).toBe('dialog:message');
    expect(dialog.type).toBe('info');
    expect(dialog.message).toContain('"profiles":2');
    expect(dialog.detail).toContain('Old: The telnet protocol is not supported.');
  });

  it('asks for a file when a choose item is picked', async () => {
    const { command, services, calls } = setup({ run: null, choose: () => 3 });
    await command.run(services);
    expect(calls[1]?.request).toEqual({ source: 'mobaxterm', file: 'pick' });
    expect(calls).toHaveLength(2);
  });

  it('shows nothing when the file dialog is cancelled or the pick is dismissed', async () => {
    const cancelled = setup({ run: null });
    await cancelled.command.run(cancelled.services);
    expect(cancelled.calls.map((c) => c.channel)).toEqual(['import:detect', 'import:run']);
    const dismissed = setup({ choose: () => null });
    await dismissed.command.run(dismissed.services);
    expect(dismissed.calls.map((c) => c.channel)).toEqual(['import:detect']);
  });

  it('cuts a long skipped list', async () => {
    const skipped = Array.from({ length: 40 }, (_, i) => ({
      name: `s${i}`,
      reason: 'r'.repeat(500),
    }));
    const { command, services, calls } = setup({
      run: { sshProfiles: 0, transferSites: 0, secrets: 0, skipped },
    });
    await command.run(services);
    const detail = (calls[2]!.request as { detail: string }).detail;
    const lines = detail.split('\n');
    expect(lines).toHaveLength(MAX_LISTED_SKIPS + 2);
    expect(lines.at(-1)).toContain('"count":25');
    expect(detail.length).toBeLessThan(4000);
  });

  it('shows an error dialog when the import fails', async () => {
    const { command, services, calls } = setup({ run: new Error('FileZilla: not valid XML') });
    await command.run(services);
    expect(calls[2]?.request).toMatchObject({
      type: 'error',
      detail: 'FileZilla: not valid XML',
    });
  });
});
