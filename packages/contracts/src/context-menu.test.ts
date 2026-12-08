import { describe, expect, it } from 'vitest';
import { contextMenuItemSpecSchema } from './context-menu';

describe('contextMenuItemSpecSchema', () => {
  it('accepts items, separators and submenus', () => {
    const spec = {
      type: 'item',
      id: 'move',
      label: 'Move to',
      submenu: [{ type: 'item', id: 'w2', label: 'Window 2' }, { type: 'separator' }],
    };
    expect(contextMenuItemSpecSchema.parse(spec)).toEqual(spec);
  });

  it('drops submenus nested deeper than three levels', () => {
    const leaf = { type: 'item', id: 'c', label: 'C', submenu: [{ type: 'item', id: 'd' }] };
    const spec = {
      type: 'item',
      id: 'a',
      submenu: [{ type: 'item', id: 'b', submenu: [leaf] }],
    };
    const parsed = contextMenuItemSpecSchema.parse(spec);
    expect(parsed.submenu?.[0]?.submenu?.[0]).toEqual({ type: 'item', id: 'c', label: 'C' });
  });
});
