import { describe, expect, it } from 'vitest';
import { createTranslator } from './translate';

describe('createTranslator', () => {
  const t = createTranslator(
    [
      { namespace: 'ws', language: 'en', resources: { hi: 'Hello {{name}}', only: 'English' } },
      { namespace: 'ws', language: 'fr', resources: { hi: 'Bonjour {{name}}' } },
    ],
    'fr',
  );

  it('uses the requested language and interpolates', () => {
    expect(t('ws', 'hi', { name: 'Ama' })).toBe('Bonjour Ama');
  });

  it('falls back to English, then to the key', () => {
    expect(t('ws', 'only')).toBe('English');
    expect(t('ws', 'missing')).toBe('missing');
  });

  it('leaves unknown placeholders alone', () => {
    expect(t('ws', 'hi')).toBe('Bonjour {{name}}');
    expect(t('ws', 'hi', { other: 1 })).toBe('Bonjour {{name}}');
  });
});
