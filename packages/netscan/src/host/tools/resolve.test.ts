import { describe, expect, it } from 'vitest';
import { resolveTarget, ToolError, type Lookup } from './resolve';

const open = (): AbortSignal => new AbortController().signal;
const answers =
  (...list: { address: string; family: number }[]): Lookup =>
  async () =>
    list;

describe('resolveTarget', () => {
  it('makes a literal address canonical without a lookup', async () => {
    const never: Lookup = () => Promise.reject(new Error('no lookup expected'));
    await expect(resolveTarget('2001:DB8:0:0::1', 'auto', open(), never)).resolves.toEqual({
      address: '2001:db8::1',
      family: 6,
    });
    await expect(resolveTarget('192.0.2.1', '4', open(), never)).resolves.toEqual({
      address: '192.0.2.1',
      family: 4,
    });
  });

  it('refuses a literal of the other family', async () => {
    await expect(resolveTarget('192.0.2.1', '6', open())).rejects.toThrow(
      new ToolError('The address is not IPv6.'),
    );
  });

  it('takes the first answer of the chosen family', async () => {
    const lookup = answers(
      { address: '192.0.2.5', family: 4 },
      { address: '2001:db8::5', family: 6 },
    );
    expect(await resolveTarget('host.test', 'auto', open(), lookup)).toEqual({
      address: '192.0.2.5',
      family: 4,
    });
    expect(await resolveTarget('host.test', '6', open(), lookup)).toEqual({
      address: '2001:db8::5',
      family: 6,
    });
  });

  it('skips answers that are not addresses', async () => {
    const lookup = answers({ address: '-oProxy', family: 4 }, { address: '192.0.2.9', family: 4 });
    expect((await resolveTarget('host.test', 'auto', open(), lookup)).address).toBe('192.0.2.9');
  });

  it('explains a name with no address of the family', async () => {
    const lookup = answers({ address: '192.0.2.5', family: 4 });
    await expect(resolveTarget('host.test', '6', open(), lookup)).rejects.toThrow(
      'The name has no IPv6 address.',
    );
  });

  it('turns a lookup failure into a plain message', async () => {
    const lookup: Lookup = () =>
      Promise.reject(Object.assign(new Error('x'), { code: 'ENOTFOUND' }));
    await expect(resolveTarget('host.test', 'auto', open(), lookup)).rejects.toThrow(
      'The name could not be resolved.',
    );
  });

  it('stops waiting for a slow lookup', async () => {
    const lookup: Lookup = () => new Promise(() => undefined);
    await expect(resolveTarget('host.test', 'auto', open(), lookup, 20)).rejects.toThrow(
      'The name took too long to resolve.',
    );
  });

  it('stops at once when cancelled', async () => {
    const controller = new AbortController();
    const pending = resolveTarget(
      'host.test',
      'auto',
      controller.signal,
      () => new Promise(() => undefined),
    );
    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow('cancelled');
  });
});
