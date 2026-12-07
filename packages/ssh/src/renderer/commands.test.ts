import { describe, expect, it } from 'vitest';
import { sshProfileSchema } from '@kentedesk/contracts';
import { quickConnectItems } from './commands';

const t = (key: string, values?: Record<string, string | number>): string =>
  values ? `${key} ${JSON.stringify(values)}` : key;

const profiles = [
  sshProfileSchema.parse({
    id: '1',
    name: 'Web',
    folder: 'work',
    host: 'web.example.com',
    username: 'deploy',
  }),
  sshProfileSchema.parse({ id: '2', name: 'Database', host: 'db.internal' }),
];

describe('quickConnectItems', () => {
  it('lists every profile for an empty query, sorted by name', () => {
    const items = quickConnectItems('', profiles, t);
    expect(items.map((item) => item.label)).toEqual(['Database', 'Web']);
  });

  it('puts the typed target first, then matching profiles', () => {
    const items = quickConnectItems('web', profiles, t);
    expect(items[0]?.value).toEqual({ type: 'target', target: { host: 'web' } });
    expect(items.slice(1).map((item) => item.label)).toEqual(['Web']);
  });

  it('parses user@host:port', () => {
    const [first] = quickConnectItems('me@10.0.0.5:2222', profiles, t);
    expect(first?.value).toEqual({
      type: 'target',
      target: { host: '10.0.0.5', port: 2222, username: 'me' },
    });
  });

  it('matches several words against name, folder, host and user', () => {
    const items = quickConnectItems('work deploy', profiles, t);
    expect(items.map((item) => item.label)).toEqual(['Web']);
  });

  it('is empty when nothing matches and the text is not a target', () => {
    expect(quickConnectItems('two words', profiles, t)).toEqual([]);
  });
});
