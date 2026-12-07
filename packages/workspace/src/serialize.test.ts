import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { TabInstance, TabKind } from '@kentedesk/contracts';
import { isClosable, restoreTab, serializeTab, type TabRecord } from './serialize';

const schema = z.object({ bufferId: z.string().min(1) });

const kind: TabKind<unknown> = {
  id: 'text',
  titleKey: 'title',
  stateSchema: schema,
  create: () => ({ bufferId: 'new' }),
  restore: (saved) => schema.parse(saved),
  render: () => {
    throw new Error('not used');
  },
};

const instance = (state: unknown): TabInstance<unknown> => ({
  serialize: () => state,
  dispose: () => undefined,
});

describe('serializeTab', () => {
  it('uses the live instance state when rendered', () => {
    const record: TabRecord = {
      id: 't1',
      kindId: 'text',
      title: 'Text',
      initialState: { bufferId: 'old' },
      instance: instance({ bufferId: 'b1' }),
    };
    expect(serializeTab(record)).toEqual({
      id: 't1',
      kind: 'text',
      title: 'Text',
      state: { bufferId: 'b1' },
    });
  });

  it('falls back to the initial state before render', () => {
    const record: TabRecord = {
      id: 't1',
      kindId: 'text',
      title: 'Text',
      initialState: { bufferId: 'old' },
      instance: null,
    };
    expect(serializeTab(record).state).toEqual({ bufferId: 'old' });
  });
});

describe('restoreTab', () => {
  const kinds = new Map([['text', kind]]);

  it('round-trips a serialized tab', () => {
    const tab = { id: 't1', kind: 'text', title: 'Text', state: { bufferId: 'b1' } };
    const result = restoreTab(tab, kinds);
    expect(result).toEqual({ ok: true, kind, state: { bufferId: 'b1' } });
  });

  it('reports unknown kinds and invalid state', () => {
    expect(restoreTab({ id: 't', kind: 'nope', title: '', state: {} }, kinds)).toEqual({
      ok: false,
      error: 'Unknown tab kind: nope',
    });
    const bad = restoreTab({ id: 't', kind: 'text', title: '', state: { bufferId: '' } }, kinds);
    expect(bad.ok).toBe(false);
  });
});

describe('isClosable', () => {
  it('detects a close() method', () => {
    expect(isClosable(instance(null))).toBe(false);
    expect(isClosable({ ...instance(null), close: () => undefined } as TabInstance<unknown>)).toBe(
      true,
    );
  });
});
