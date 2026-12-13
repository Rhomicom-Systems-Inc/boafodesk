import { describe, expect, it } from 'vitest';
import { MAX_SCALE, MIN_SCALE, clampScale, fitScale, stepScale } from './zoom';

describe('image zoom', () => {
  it('steps up and down through fixed levels', () => {
    expect(stepScale(1, 1)).toBe(1.25);
    expect(stepScale(1, -1)).toBe(0.75);
    expect(stepScale(0.9, 1)).toBe(1);
    expect(stepScale(0.9, -1)).toBe(0.75);
  });

  it('stays at either end', () => {
    expect(stepScale(MAX_SCALE, 1)).toBe(MAX_SCALE);
    expect(stepScale(MIN_SCALE, -1)).toBe(MIN_SCALE);
  });

  it('clamps and replaces a value that is not a number', () => {
    expect(clampScale(1000)).toBe(MAX_SCALE);
    expect(clampScale(0)).toBe(MIN_SCALE);
    expect(clampScale(Number.NaN)).toBe(1);
  });

  it('fits a large image and never enlarges a small one', () => {
    expect(fitScale({ width: 500, height: 500 }, { width: 1000, height: 500 })).toBe(0.5);
    expect(fitScale({ width: 500, height: 500 }, { width: 16, height: 16 })).toBe(1);
    expect(fitScale({ width: 0, height: 0 }, { width: 16, height: 16 })).toBe(1);
  });
});
