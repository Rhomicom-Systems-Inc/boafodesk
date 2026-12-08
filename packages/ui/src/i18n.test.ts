import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from './i18n';

describe('createI18n', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('is ready on return and serves the bundled English strings', () => {
    const i18n = createI18n([], 'en');

    expect(i18n.isInitialized).toBe(true);
    expect(i18n.t('app.name')).toBe('Boafodesk');
    expect(
      i18n.t('app.info', { version: '1.2.3', platform: 'linux', arch: 'x64', windowId: 4 }),
    ).toBe('1.2.3 · linux/x64 · window 4');
  });

  it('keeps each package in its own namespace', () => {
    const i18n = createI18n(
      [
        { namespace: 'terminal', language: 'en', resources: { title: 'Terminal' } },
        { namespace: 'editor-md', language: 'en', resources: { title: 'Markdown' } },
        { namespace: 'terminal', language: 'en', resources: { tab: { close: 'Close' } } },
      ],
      'en',
    );

    expect(i18n.t('title', { ns: 'terminal' })).toBe('Terminal');
    expect(i18n.t('terminal:tab.close')).toBe('Close');
    expect(i18n.t('title', { ns: 'editor-md' })).toBe('Markdown');
    expect(i18n.getFixedT(null, 'terminal')('title')).toBe('Terminal');
    expect(i18n.t('title')).toBe('title');
  });

  it('falls back to English for an unknown language or a missing key', () => {
    const i18n = createI18n(
      [
        { namespace: 'terminal', language: 'en', resources: { title: 'Terminal', kill: 'Kill' } },
        { namespace: 'terminal', language: 'fr', resources: { title: 'Terminal (fr)' } },
      ],
      'fr-CA',
    );

    expect(i18n.t('app.name')).toBe('Boafodesk');
    expect(i18n.t('terminal:title')).toBe('Terminal (fr)');
    expect(i18n.t('terminal:kill')).toBe('Kill');
  });

  it('does not HTML-escape interpolated values', () => {
    const i18n = createI18n(
      [{ namespace: 'x', language: 'en', resources: { path: '{{p}}' } }],
      'en',
    );
    expect(i18n.t('x:path', { p: '/a/<b>&c' })).toBe('/a/<b>&c');
  });

  it('logs each missing key once when asked to', () => {
    const i18n = createI18n([], 'en', { logMissingKeys: true });

    expect(i18n.t('nope.missing')).toBe('nope.missing');
    i18n.t('nope.missing');
    i18n.t('other', { ns: 'terminal' });

    expect(warn.mock.calls).toEqual([
      ['Missing translation: ui:nope.missing'],
      ['Missing translation: terminal:other'],
    ]);
  });

  it('stays quiet about missing keys by default', () => {
    const i18n = createI18n([], 'en');
    i18n.t('nope.missing');
    expect(warn).not.toHaveBeenCalled();
  });

  it('returns independent instances', () => {
    const a = createI18n([{ namespace: 'x', language: 'en', resources: { k: 'A' } }], 'en');
    const b = createI18n([], 'en');
    expect(a.t('x:k')).toBe('A');
    expect(b.t('x:k')).toBe('k');
  });
});
