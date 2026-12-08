import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuickPickItem } from '@boafodesk/contracts';
import { QuickPickModel } from './quick-pick-model';

const item = (label: string): QuickPickItem<string> => ({ label, value: label });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('QuickPickModel', () => {
  it('loads the initial query at once and highlights the first item', async () => {
    const items = vi.fn((query: string) => [item(`${query}1`), item(`${query}2`)]);
    const model = new QuickPickModel({ placeholder: 'p', initialQuery: 'a', items }, () => {}, 50);
    model.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(items).toHaveBeenCalledWith('a');
    expect(model.state.items.map((i) => i.label)).toEqual(['a1', 'a2']);
    expect(model.selected()?.value).toBe('a1');
  });

  it('offers nothing to accept while the items belong to an older query', async () => {
    const items = vi.fn((query: string) => [item(`${query}1`)]);
    const model = new QuickPickModel({ placeholder: 'p', items }, () => {}, 50);
    model.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(model.acceptable()?.value).toBe('1');
    model.setQuery('new');
    expect(model.selected()?.value).toBe('1');
    expect(model.acceptable()).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(model.acceptable()?.value).toBe('new1');
  });

  it('debounces typing', async () => {
    const items = vi.fn((query: string) => [item(query)]);
    const model = new QuickPickModel({ placeholder: 'p', items }, () => {}, 50);
    model.start();
    model.setQuery('a');
    model.setQuery('ab');
    model.setQuery('abc');
    await vi.advanceTimersByTimeAsync(49);
    expect(items).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(items).toHaveBeenCalledTimes(2);
    expect(items).toHaveBeenLastCalledWith('abc');
  });

  it('drops answers for queries that are no longer current', async () => {
    const resolvers = new Map<string, (items: QuickPickItem<string>[]) => void>();
    const model = new QuickPickModel<string>(
      {
        placeholder: 'p',
        items: (query) => new Promise((resolve) => resolvers.set(query, resolve)),
      },
      () => {},
      10,
    );
    model.start();
    model.setQuery('new');
    await vi.advanceTimersByTimeAsync(10);
    resolvers.get('new')?.([item('fresh')]);
    await vi.advanceTimersByTimeAsync(0);
    resolvers.get('')?.([item('stale')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(model.state.items.map((i) => i.label)).toEqual(['fresh']);
    expect(model.state.loading).toBe(false);
  });

  it('reports provider errors and keeps working', async () => {
    let fail = true;
    const model = new QuickPickModel<string>(
      {
        placeholder: 'p',
        items: (query) => {
          if (fail) throw new Error('boom');
          return [item(query)];
        },
      },
      () => {},
      10,
    );
    model.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(model.state.error).toBe('boom');
    fail = false;
    model.setQuery('x');
    await vi.advanceTimersByTimeAsync(10);
    expect(model.state.error).toBeNull();
    expect(model.selected()?.value).toBe('x');
  });

  it('wraps the highlight around the ends', async () => {
    const model = new QuickPickModel(
      { placeholder: 'p', items: () => [item('a'), item('b'), item('c')] },
      () => {},
    );
    model.start();
    await vi.advanceTimersByTimeAsync(0);
    model.move(-1);
    expect(model.selected()?.value).toBe('c');
    model.move(1);
    expect(model.selected()?.value).toBe('a');
    model.setActive(1);
    expect(model.selected()?.value).toBe('b');
  });

  it('ignores answers after dispose', async () => {
    const onChange = vi.fn();
    const model = new QuickPickModel({ placeholder: 'p', items: () => [item('a')] }, onChange);
    model.start();
    model.dispose();
    await vi.advanceTimersByTimeAsync(100);
    expect(onChange).not.toHaveBeenCalled();
  });
});
