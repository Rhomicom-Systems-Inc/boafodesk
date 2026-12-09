// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createForwardForm, describeForward, parseForwardInput } from './forwards';

const base = { bindHost: '', bindPort: '8080', destHost: 'db', destPort: '5432' };

describe('parseForwardInput', () => {
  it('builds a local forward with the default bind host', () => {
    expect(parseForwardInput({ ...base, type: 'local' })).toEqual({
      ok: true,
      spec: {
        type: 'local',
        bindHost: '127.0.0.1',
        bindPort: 8080,
        destHost: 'db',
        destPort: 5432,
      },
    });
  });

  it('allows bind port 0 and ignores the destination of a dynamic forward', () => {
    expect(parseForwardInput({ ...base, type: 'dynamic', bindPort: '0', destPort: 'x' })).toEqual({
      ok: true,
      spec: { type: 'dynamic', bindHost: '127.0.0.1', bindPort: 0 },
    });
  });

  it.each([
    [{ bindPort: '' }, 'forwardBadBindPort'],
    [{ bindPort: '70000' }, 'forwardBadBindPort'],
    [{ destHost: ' ' }, 'forwardBadDestHost'],
    [{ destPort: '0' }, 'forwardBadDestPort'],
    [{ destPort: 'abc' }, 'forwardBadDestPort'],
  ])('rejects %j', (patch, errorKey) => {
    expect(parseForwardInput({ ...base, ...patch, type: 'remote' })).toEqual({
      ok: false,
      errorKey,
    });
  });
});

describe('describeForward', () => {
  const t = (key: string, values?: Record<string, string | number>): string =>
    `${key}:${JSON.stringify(values ?? {})}`;

  it('names bind and destination', () => {
    expect(
      describeForward({ type: 'local', bindHost: 'h', bindPort: 1, destHost: 'd', destPort: 2 }, t),
    ).toBe('forwardLocal:{"bind":"h:1","dest":"d:2"}');
    expect(describeForward({ type: 'dynamic', bindHost: 'h', bindPort: 0 }, t)).toContain(
      'forwardAnyPort',
    );
  });
});

describe('createForwardForm', () => {
  const t = (key: string): string => key;

  afterEach(() => {
    document.body.replaceChildren();
  });

  it('links error.id via aria-describedby, marks and focuses the invalid input, and clears on type change or valid submit', () => {
    const onAdd = vi.fn();
    const { element } = createForwardForm(t, onAdd);
    document.body.append(element);

    const error = element.querySelector<HTMLElement>('.kd-ssh-error');
    expect(error?.id).toBeTruthy();
    const inputs = [...element.querySelectorAll<HTMLInputElement>('input')];
    const [bindHost, bindPort, destHost, destPort] = inputs;
    for (const input of inputs) {
      expect(input.getAttribute('aria-describedby')).toBe(error?.id);
    }

    const add = element.querySelector<HTMLButtonElement>('button');
    add?.click();
    expect(error?.textContent).toBe('forwardBadBindPort');
    expect(bindPort?.getAttribute('aria-invalid')).toBe('true');
    expect(destHost?.hasAttribute('aria-invalid')).toBe(false);
    expect(document.activeElement).toBe(bindPort);

    if (!bindPort || !destHost || !destPort || !bindHost) throw new Error('missing inputs');
    bindPort.value = '8080';
    add?.click();
    expect(error?.textContent).toBe('forwardBadDestHost');
    expect(bindPort.hasAttribute('aria-invalid')).toBe(false);
    expect(destHost.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(destHost);

    const select = element.querySelector<HTMLSelectElement>('select');
    if (!select) throw new Error('missing select');
    select.value = 'dynamic';
    select.dispatchEvent(new Event('change'));
    expect(destHost.hasAttribute('aria-invalid')).toBe(false);
    expect(error?.textContent).toBe('');

    select.value = 'local';
    select.dispatchEvent(new Event('change'));
    destHost.value = 'db';
    destPort.value = '0';
    add?.click();
    expect(error?.textContent).toBe('forwardBadDestPort');
    expect(destPort.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(destPort);

    destPort.value = '5432';
    add?.click();
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(destPort.hasAttribute('aria-invalid')).toBe(false);
    expect(error?.textContent).toBe('');
  });
});
