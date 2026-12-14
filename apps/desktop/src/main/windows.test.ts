import { afterEach, describe, expect, it, vi } from 'vitest';

const created = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock('electron', () => ({
  BrowserWindow: class {
    readonly id = 1;
    constructor(options: Record<string, unknown>) {
      created.push(options);
    }
    on(): void {}
    once(): void {}
    loadURL(): Promise<void> {
      return Promise.resolve();
    }
    loadFile(): Promise<void> {
      return Promise.resolve();
    }
  },
}));
vi.mock('../../build/icons/512x512.png?asset', () => ({ default: 'icon.png' }));

import { WindowManager } from './windows';

const platform = process.platform;

function createOn(os: NodeJS.Platform): Record<string, unknown> {
  Object.defineProperty(process, 'platform', { value: os });
  created.length = 0;
  new WindowManager({ kind: 'file', path: '/app/index.html' }).create();
  return created[0]!;
}

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform });
});

describe('WindowManager.create', () => {
  it('creates macOS windows with vibrancy, so translucent areas are cleared between frames', () => {
    expect(createOn('darwin')).toMatchObject({
      vibrancy: 'under-window',
      visualEffectState: 'active',
    });
  });

  it('gives no vibrancy on Windows and Linux', () => {
    expect(createOn('win32')).not.toHaveProperty('vibrancy');
    expect(createOn('linux')).not.toHaveProperty('vibrancy');
  });
});
