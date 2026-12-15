import { describe, expect, it } from 'vitest';
import { createNetToolsTabState, restoreNetToolsTabState } from './state';

describe('net tools tab state', () => {
  it('has defaults for every page', () => {
    const state = createNetToolsTabState();
    expect(state.page).toBe('ping');
    expect(state.ping).toEqual({ target: '', family: 'auto', count: 4, continuous: false });
    expect(state.tls.port).toBe(443);
    expect(state.dns.type).toBe('A');
  });

  it('fills the target of every page from init.target', () => {
    const state = createNetToolsTabState({ target: ' 10.0.0.5 ', page: 'ports' });
    expect(state.page).toBe('ports');
    expect(state.ping.target).toBe('10.0.0.5');
    expect(state.traceroute.target).toBe('10.0.0.5');
    expect(state.dns.name).toBe('10.0.0.5');
    expect(state.ports.target).toBe('10.0.0.5');
    expect(state.tls.target).toBe('10.0.0.5');
    expect(state.subnet.input).toBe('');
  });

  it('falls back to defaults field by field', () => {
    const state = restoreNetToolsTabState({
      page: 'nope',
      ping: { target: 'a.example', count: 'many', family: 9 },
      tls: 5,
      dns: { type: 'MX', server: 3 },
    });
    expect(state.page).toBe('ping');
    expect(state.ping).toEqual({
      target: 'a.example',
      family: 'auto',
      count: 4,
      continuous: false,
    });
    expect(state.tls.port).toBe(443);
    expect(state.dns).toEqual({ name: '', type: 'MX', server: '' });
  });

  it.each([null, 'text', 7, []])('gives the defaults for %j', (saved) => {
    expect(restoreNetToolsTabState(saved)).toEqual(createNetToolsTabState());
  });
});
