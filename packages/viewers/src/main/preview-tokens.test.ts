import { describe, expect, it } from 'vitest';
import { previewTokenSchema } from '@boafodesk/contracts';
import {
  PreviewTokenStore,
  TooManyPreviewsError,
  previewUrl,
  tokenOfUrl,
  type PreviewEntryInit,
} from './preview-tokens';

const init: PreviewEntryInit = {
  path: '/work/site/index.html',
  file: '/work/site/index.html',
  name: 'index.html',
  folder: '/work/site',
  allowRemote: false,
};

describe('PreviewTokenStore', () => {
  it('issues 32 random bytes as lower-case hex and the URL of the file', () => {
    const store = new PreviewTokenStore();
    const entry = store.issue(1, 'tab', init);
    expect(previewTokenSchema.safeParse(entry.token).success).toBe(true);
    expect(entry.url).toBe(`kd-preview://${entry.token}/index.html`);
    expect(store.get(entry.token)).toBe(entry);
    expect(store.fromUrl(`${entry.url}#top`)).toBe(entry);
  });

  it('encodes the file name as one path segment', () => {
    const token = 'a'.repeat(64);
    expect(previewUrl(token, 'my page #1?.html')).toBe(
      `kd-preview://${token}/my%20page%20%231%3F.html`,
    );
  });

  it('forgets the earlier token of the tab when it asks again', () => {
    const store = new PreviewTokenStore();
    const first = store.issue(1, 'tab', init);
    const second = store.issue(1, 'tab', init);
    expect(second.token).not.toBe(first.token);
    expect(store.get(first.token)).toBeUndefined();
    expect(store.countFor(1)).toBe(1);
  });

  it('keys tokens by window and tab, never by tab alone', () => {
    const store = new PreviewTokenStore();
    const one = store.issue(1, 'tab', init);
    const two = store.issue(2, 'tab', init);
    store.close(2, 'tab');
    expect(store.get(one.token)).toBe(one);
    expect(store.get(two.token)).toBeUndefined();
    // Closing from another window does nothing.
    store.close(3, 'tab');
    expect(store.get(one.token)).toBe(one);
  });

  it('refuses past the per-window limit, but a tab may renew its own token', () => {
    const store = new PreviewTokenStore(2);
    store.issue(1, 'a', init);
    store.issue(1, 'b', init);
    expect(() => store.issue(1, 'c', init)).toThrow(TooManyPreviewsError);
    expect(() => store.issue(1, 'b', init)).not.toThrow();
    expect(() => store.issue(2, 'c', init)).not.toThrow();
  });

  it('forgets every token of a window and tells listeners', () => {
    const store = new PreviewTokenStore();
    const forgotten: string[] = [];
    store.onForget((entry) => forgotten.push(entry.tabId));
    const a = store.issue(1, 'a', init);
    store.issue(1, 'b', init);
    const other = store.issue(2, 'a', init);
    store.forgetWindow(1);
    expect(forgotten.sort()).toEqual(['a', 'b']);
    expect(store.get(a.token)).toBeUndefined();
    expect(store.get(other.token)).toBe(other);
    expect(store.countFor(1)).toBe(0);
  });

  it('draws again on the unlikely chance of a repeated token', () => {
    const draws = [Buffer.alloc(32, 1), Buffer.alloc(32, 1), Buffer.alloc(32, 2)];
    const store = new PreviewTokenStore(10, () => draws.shift() as Buffer);
    const first = store.issue(1, 'a', init);
    const second = store.issue(1, 'b', init);
    expect(first.token).toBe('01'.repeat(32));
    expect(second.token).toBe('02'.repeat(32));
  });
});

describe('tokenOfUrl', () => {
  it('reads the token from the host of a preview URL only', () => {
    const token = 'b'.repeat(64);
    expect(tokenOfUrl(`kd-preview://${token}/x.html`)).toBe(token);
    for (const url of [
      `https://${token}/x.html`,
      'kd-preview://short/x.html',
      `kd-preview://${'G'.repeat(64)}/x.html`,
      'not a url',
      '',
    ]) {
      expect(tokenOfUrl(url), url).toBeNull();
    }
  });
});
