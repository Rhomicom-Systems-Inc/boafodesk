// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createIcon, ICON_NAMES } from './index';

describe('icons', () => {
  it.each(ICON_NAMES)('creates a valid 16px SVG icon for %s', (name) => {
    const svg = createIcon(name);
    expect(svg.tagName.toLowerCase()).toBe('svg');
    expect(svg.getAttribute('viewBox')).toBe('0 0 16 16');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.childElementCount).toBeGreaterThan(0);
  });

  it('applies label and size options when provided', () => {
    const svg = createIcon('search', { size: 14, className: 'kd-icon', label: 'Find' });
    expect(svg.getAttribute('width')).toBe('14');
    expect(svg.getAttribute('height')).toBe('14');
    expect(svg.getAttribute('class')).toBe('kd-icon');
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe('Find');
    expect(svg.hasAttribute('aria-hidden')).toBe(false);
  });
});
