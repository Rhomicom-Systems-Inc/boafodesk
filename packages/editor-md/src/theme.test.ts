import { unavailableWorkbenchServices } from '@kentedesk/contracts';
import { describe, expect, it } from 'vitest';
import { MemoryApi } from './memory-api';
import { themeSetting } from './settings';
import { useMarkdownTheme } from './theme';

/** A theme:read answer the test releases by hand. */
function slowThemes(api: MemoryApi) {
  const pending = new Map<string, (css: string) => void>();
  api.handle(
    'theme:read',
    ({ id }) =>
      new Promise<{ css: string }>((resolve) => pending.set(id, (css) => resolve({ css }))),
  );
  return pending;
}

function setup(initial: string) {
  const api = new MemoryApi();
  const pending = slowThemes(api);
  const listeners: Array<(value: unknown) => void> = [];
  const services = unavailableWorkbenchServices({
    settings: {
      get: <T>(key: string) => (key === themeSetting.key ? initial : undefined) as T,
      set: () => Promise.resolve(),
      onChange: (_key, listener) => {
        listeners.push(listener);
        return () => {};
      },
    },
  });
  const change = (value: string) => {
    for (const listener of listeners) listener(value);
  };
  return { api, pending, services, change };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const style = () => document.getElementById('kd-markdown-user-theme');

describe('useMarkdownTheme', () => {
  it('keeps the newest choice when an older read answers late', async () => {
    const { api, pending, services, change } = setup('old');
    const release = useMarkdownTheme(document, services, api, () => {});
    change('new');
    await flush();
    pending.get('new')!('p { color: green }');
    await flush();
    pending.get('old')!('p { color: red }');
    await flush();
    expect(style()?.textContent).toContain('green');
    expect(style()?.textContent).not.toContain('red');
    release();
    expect(style()).toBeNull();
  });

  it('adds nothing when the last tab closed before the read answered', async () => {
    const { api, pending, services } = setup('late');
    const release = useMarkdownTheme(document, services, api, () => {});
    release();
    await flush();
    pending.get('late')!('p { color: blue }');
    await flush();
    expect(style()).toBeNull();
  });
});
