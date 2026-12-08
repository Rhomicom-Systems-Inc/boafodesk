import { describe, expect, it } from 'vitest';
import { createScannerTabState, restoreScannerTabState } from './tab-state';

describe('scanner tab state', () => {
  it('has defaults', () => {
    expect(createScannerTabState()).toEqual({
      target: '',
      profile: 'common',
      customPorts: '',
      resolveNames: true,
      savedId: null,
      scanId: null,
      vendorNoticeDismissed: false,
    });
  });

  it('restores saved state and repairs bad fields', () => {
    expect(
      restoreScannerTabState({ target: '10.0.0.0/24', profile: 'bogus', savedId: 3, scanId: 4 }),
    ).toMatchObject({ target: '10.0.0.0/24', profile: 'common', savedId: 3, scanId: null });
  });

  it('never throws', () => {
    expect(restoreScannerTabState(null)).toEqual(createScannerTabState());
    expect(restoreScannerTabState([1])).toEqual(createScannerTabState());
  });
});
