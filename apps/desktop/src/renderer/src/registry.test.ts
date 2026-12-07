import { describe, expect, it, vi } from 'vitest';
import type { RendererModule, WorkbenchServices } from '@kentedesk/contracts';
import { RendererRegistryImpl } from './registry';

describe('RendererRegistryImpl', () => {
  it('collects activate hooks in module order, bound to their module', () => {
    const calls: string[] = [];
    const first: RendererModule & { name: string } = {
      id: 'first',
      name: 'first',
      register() {},
      activate() {
        calls.push(this.name);
      },
    };
    const plain: RendererModule = { id: 'plain', register: vi.fn() };
    const second: RendererModule = {
      id: 'second',
      register() {},
      activate: () => void calls.push('second'),
    };

    const registry = new RendererRegistryImpl();
    registry.registerAll([first, plain, second]);

    expect(plain.register).toHaveBeenCalledWith(registry);
    expect(registry.activations).toHaveLength(2);
    const services = {} as WorkbenchServices;
    for (const activate of registry.activations) activate(services);
    expect(calls).toEqual(['first', 'second']);
  });
});
