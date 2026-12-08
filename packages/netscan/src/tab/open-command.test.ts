import { describe, expect, it } from 'vitest';
import { unavailableWorkbenchServices, type ActiveTab } from '@boafodesk/contracts';
import { openScannerCommand } from './open-command';

const tab = (tabId: string, kindId: string): ActiveTab => ({
  tabId,
  kindId,
  title: kindId,
  instance: null,
});

describe('netscan.open', () => {
  it('has the palette id and an i18n title', () => {
    expect(openScannerCommand.id).toBe('netscan.open');
    expect(openScannerCommand.titleKey).toBe('netscan:openScanner');
  });

  it('focuses an existing scanner tab', async () => {
    const focused: string[] = [];
    const services = unavailableWorkbenchServices({
      listTabs: () => [tab('a', 'terminal'), tab('b', 'scanner')],
      focusTab: (id) => void focused.push(id),
    });
    await openScannerCommand.run(services);
    expect(focused).toEqual(['b']);
  });

  it('opens one when there is none', async () => {
    const opened: string[] = [];
    const focused: string[] = [];
    const services = unavailableWorkbenchServices({
      listTabs: () => [],
      openTab: (kind) => {
        opened.push(kind);
        return 'new';
      },
      focusTab: (id) => void focused.push(id),
    });
    await openScannerCommand.run(services);
    expect(opened).toEqual(['scanner']);
    expect(focused).toEqual(['new']);
  });
});
