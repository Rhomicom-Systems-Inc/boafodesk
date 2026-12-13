// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeApi, createFakeContext } from '../test-helpers';
import { createImageTabKind } from './image-tab';

const PATH = '/pictures/cat.png';

/** jsdom never loads pictures, so each Image made by the tab is kept for the test to finish by hand. */
class FakeImage extends EventTarget {
  static all: FakeImage[] = [];
  className = '';
  alt = '';
  draggable = true;
  src = '';
  naturalWidth = 400;
  naturalHeight = 200;
  private readonly node = document.createElement('img');
  constructor() {
    super();
    FakeImage.all.push(this);
  }
  get classList(): DOMTokenList {
    return this.node.classList;
  }
  remove(): void {
    this.node.remove();
  }
  finish(type: 'load' | 'error'): void {
    this.dispatchEvent(new Event(type));
  }
}

beforeEach(() => {
  FakeImage.all = [];
  vi.stubGlobal('Image', FakeImage);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function open(files: Record<string, unknown>) {
  const fake = createFakeApi({ 'file:stat': () => files[PATH] ?? null });
  const kind = createImageTabKind({ api: () => fake.api });
  const tab = createFakeContext();
  const host = document.createElement('div');
  document.body.append(host);
  const instance = kind.render(host, kind.create({ path: PATH }), tab.context);
  await vi.waitFor(() => {
    if (files[PATH] !== undefined) expect(FakeImage.all.length).toBeGreaterThan(0);
  });
  return { fake, tab, host, instance, kind };
}

const STAT = { size: 2048, mtimeMs: 7, isFile: true, isDirectory: false };

describe('ImageTab', () => {
  it('loads the picture through the file scheme and starts watching the file', async () => {
    const { fake, tab } = await open({ [PATH]: STAT });
    expect(FakeImage.all[0]?.src).toContain('kd-file:');
    expect(FakeImage.all[0]?.src).toContain('?v=7');
    expect(fake.calls.map((call) => call.channel)).toContain('file:watch');
    expect(tab.titles).toEqual(['cat.png']);
  });

  it('shows size and dimensions in the status bar and clears them on dispose', async () => {
    const { tab, instance } = await open({ [PATH]: STAT });
    FakeImage.all[0]?.finish('load');
    expect(tab.statuses.get('viewers.image')).toBe('400 x 200 px, 2.0 KB');
    instance.dispose();
    expect(tab.statuses.get('viewers.image')).toBeNull();
  });

  it('shows a message when the file is missing', async () => {
    const fake = createFakeApi({ 'file:stat': () => null });
    const kind = createImageTabKind({ api: () => fake.api });
    const tab = createFakeContext();
    const host = document.createElement('div');
    kind.render(host, kind.create({ path: PATH }), tab.context);
    await vi.waitFor(() => {
      expect(host.querySelector('.kd-media-message')?.textContent).toContain(
        'cat.png is no longer there',
      );
    });
  });

  it('shows a message when the file is not a picture', async () => {
    const { host } = await open({ [PATH]: STAT });
    FakeImage.all[0]?.finish('error');
    expect(host.querySelector('.kd-media-message')?.textContent).toContain('could not be shown');
  });

  it('loads again when the file changes and shows the message when it is deleted', async () => {
    const { fake, host } = await open({ [PATH]: STAT });
    fake.emit('file:changed', { path: PATH, change: 'changed', mtimeMs: 9 });
    await vi.waitFor(() => expect(FakeImage.all).toHaveLength(2));
    fake.emit('file:changed', { path: PATH, change: 'deleted', mtimeMs: 0 });
    expect(host.querySelector('.kd-media-message')?.textContent).toContain('no longer there');
  });

  it('zooms with the keyboard and saves the zoom in its state', async () => {
    const { host, instance, tab } = await open({ [PATH]: STAT });
    FakeImage.all[0]?.finish('load');
    const root = host.querySelector('.kd-image') as HTMLElement;
    root.dispatchEvent(new KeyboardEvent('keydown', { key: '1', ctrlKey: true, bubbles: true }));
    expect(instance.serialize()).toMatchObject({ mode: 'custom', scale: 1 });
    root.dispatchEvent(new KeyboardEvent('keydown', { key: '+', ctrlKey: true, bubbles: true }));
    expect(instance.serialize()).toMatchObject({ mode: 'custom', scale: 1.25 });
    root.dispatchEvent(new KeyboardEvent('keydown', { key: '0', metaKey: true, bubbles: true }));
    expect(instance.serialize()).toMatchObject({ mode: 'fit' });
    expect(tab.stateChanges.count).toBeGreaterThan(0);
  });
});
