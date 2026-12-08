import { describe, expect, it } from 'vitest';
import { buildCloseConfirmation, MAX_LISTED, selectCloseRange } from './tab-close';

const t = (key: string, values?: Record<string, string | number>) =>
  values ? `${key} ${JSON.stringify(values)}` : key;

describe('selectCloseRange', () => {
  const ids = ['a', 'b', 'c', 'd'];

  it.each([
    ['one', ['b']],
    ['others', ['a', 'c', 'd']],
    ['left', ['a']],
    ['right', ['c', 'd']],
    ['all', ['a', 'b', 'c', 'd']],
  ] as const)('selects %s of b', (range, expected) => {
    expect(selectCloseRange(ids, 'b', range)).toEqual(expected);
  });

  it('selects nothing left of the first tab or right of the last', () => {
    expect(selectCloseRange(ids, 'a', 'left')).toEqual([]);
    expect(selectCloseRange(ids, 'd', 'right')).toEqual([]);
  });

  it('selects nothing for a tab outside the group', () => {
    expect(selectCloseRange(ids, 'x', 'all')).toEqual([]);
  });
});

describe('buildCloseConfirmation', () => {
  it('returns null when nothing would be lost', () => {
    expect(buildCloseConfirmation([{ title: 'a', dirty: false, risks: [] }], t)).toBeNull();
  });

  it('lists unsaved tabs and risks with save buttons', () => {
    const confirmation = buildCloseConfirmation(
      [
        { title: 'a.md', dirty: true, risks: [] },
        { title: 'b.md', dirty: true, risks: [] },
        { title: 'host', dirty: false, risks: [{ kind: 'ssh', label: 'connected' }] },
        { title: 'clean', dirty: false, risks: [] },
      ],
      t,
    );
    expect(confirmation).toEqual({
      message: 'closeTabsMessage {"count":4}',
      detail: [
        'closeLossUnsaved {"title":"a.md"}',
        'closeLossUnsaved {"title":"b.md"}',
        'closeLossRisk {"title":"host","label":"connected"}',
      ].join('\n'),
      buttons: ['saveAllAndClose', 'closeWithoutSaving', 'cancel'],
      saveId: 0,
      cancelId: 2,
    });
  });

  it('offers Close and Cancel when nothing is unsaved', () => {
    const confirmation = buildCloseConfirmation(
      [{ title: 'sh', dirty: false, risks: [{ kind: 'process', label: 'vim is running' }] }],
      t,
    );
    expect(confirmation?.buttons).toEqual(['close', 'cancel']);
    expect(confirmation?.saveId).toBe(-1);
    expect(confirmation?.cancelId).toBe(1);
  });

  it('shortens a long list', () => {
    const losses = Array.from({ length: MAX_LISTED + 3 }, (_, i) => ({
      title: `t${i}`,
      dirty: true,
      risks: [],
    }));
    const lines = buildCloseConfirmation(losses, t)?.detail.split('\n') ?? [];
    expect(lines).toHaveLength(MAX_LISTED + 1);
    expect(lines.at(-1)).toBe('closeLossMore {"count":3}');
  });
});
