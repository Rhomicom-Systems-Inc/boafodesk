import { describe, expect, it, vi } from 'vitest';
import {
  unavailableWorkbenchServices,
  type ActiveTab,
  type QuickPickOptions,
} from '@kentedesk/contracts';
import { goToLineCommand, parseLocation, toggleWordWrapCommand } from './commands';

const tab = (kindId: string, reveal = vi.fn()): ActiveTab => ({
  tabId: 't',
  kindId,
  title: 't',
  instance: { serialize: () => ({}), dispose: () => undefined, reveal },
});

describe('parseLocation', () => {
  it('reads line and optional column', () => {
    expect(parseLocation('12')).toEqual({ line: 12 });
    expect(parseLocation(' 12 : 4 ')).toEqual({ line: 12, column: 4 });
    expect(parseLocation('0')).toBeNull();
    expect(parseLocation('abc')).toBeNull();
    expect(parseLocation('')).toBeNull();
  });
});

describe('commands', () => {
  it('are enabled only for code tabs', () => {
    const code = unavailableWorkbenchServices({ activeTab: () => tab('code') });
    const other = unavailableWorkbenchServices({ activeTab: () => tab('markdown') });
    expect(goToLineCommand.enabled?.(code)).toBe(true);
    expect(goToLineCommand.enabled?.(other)).toBe(false);
    expect(toggleWordWrapCommand.enabled?.(other)).toBe(false);
    expect(goToLineCommand.keybinding).toBe('Ctrl+G');
  });

  it('goToLine reveals the picked location', async () => {
    const reveal = vi.fn();
    let options: QuickPickOptions<{ line: number }> | null = null;
    const services = unavailableWorkbenchServices({
      activeTab: () => tab('code', reveal),
      showQuickPick: (<T>(opts: QuickPickOptions<T>) => {
        options = opts as unknown as QuickPickOptions<{ line: number }>;
        return Promise.resolve((opts.items('42') as unknown as { value: T }[])[0]!.value);
      }) as never,
    });
    await goToLineCommand.run(services);
    expect(reveal).toHaveBeenCalledWith({ line: 42 });
    expect(options!.items('nope')).toEqual([]);
  });

  it('toggleWordWrap flips the setting and starts from the default when it is missing', async () => {
    const set = vi.fn(() => Promise.resolve());
    await toggleWordWrapCommand.run(
      unavailableWorkbenchServices({
        settings: { get: <T>(): T => true as T, set, onChange: () => () => undefined },
      }),
    );
    expect(set).toHaveBeenCalledWith('code.wordWrap', false);
    await toggleWordWrapCommand.run(
      unavailableWorkbenchServices({
        settings: {
          get: () => {
            throw new Error('x');
          },
          set,
          onChange: () => () => undefined,
        },
      }),
    );
    expect(set).toHaveBeenLastCalledWith('code.wordWrap', true);
  });
});
