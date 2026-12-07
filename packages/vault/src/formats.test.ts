import { describe, expect, it } from 'vitest';
import {
  buildVaultFile,
  decodeExport,
  decryptVaultSecrets,
  encodeExport,
  ExportFormatError,
  newDataKey,
  unwrapDataKey,
} from './formats';
import { TEST_KDF } from './test-support';

const secrets = new Map([
  ['ssh:a:password', 'hunter2-secret'],
  ['ssh:b:passphrase', 'pässphrase'],
]);

function flipBase64Byte(value: string, index: number): string {
  const bytes = Buffer.from(value, 'base64');
  bytes[index] = (bytes[index] ?? 0) ^ 1;
  return bytes.toString('base64');
}

describe('vault file', () => {
  it('unwraps the data key with the right password and reads the secrets', async () => {
    const dataKey = newDataKey();
    const file = await buildVaultFile('master password', dataKey, secrets, TEST_KDF);
    const unwrapped = await unwrapDataKey(file, 'master password');
    expect(unwrapped?.equals(dataKey)).toBe(true);
    expect(decryptVaultSecrets(dataKey, file)).toEqual(secrets);
  });

  it('returns null for a wrong password', async () => {
    const file = await buildVaultFile('master password', newDataKey(), secrets, TEST_KDF);
    expect(await unwrapDataKey(file, 'master passwore')).toBeNull();
  });

  it('detects a changed byte in the secrets block', async () => {
    const dataKey = newDataKey();
    const file = await buildVaultFile('master password', dataKey, secrets, TEST_KDF);
    const tampered = {
      ...file,
      secrets: { ...file.secrets, data: flipBase64Byte(file.secrets.data, 2) },
    };
    expect(decryptVaultSecrets(dataKey, tampered)).toBeNull();
  });

  it('detects edited KDF settings', async () => {
    const file = await buildVaultFile('master password', newDataKey(), secrets, TEST_KDF);
    const tampered = { ...file, kdf: { ...file.kdf, r: 9 } };
    expect(await unwrapDataKey(tampered, 'master password')).toBeNull();
  });
});

describe('export file', () => {
  it('round-trips', async () => {
    const text = await encodeExport(secrets, 'export passphrase', TEST_KDF);
    expect(text).not.toContain('hunter2-secret');
    expect(await decodeExport(text, 'export passphrase')).toEqual(secrets);
  });

  it('returns null for a wrong passphrase', async () => {
    const text = await encodeExport(secrets, 'export passphrase', TEST_KDF);
    expect(await decodeExport(text, 'wrong passphrase')).toBeNull();
  });

  it('returns null for a changed byte', async () => {
    const text = await encodeExport(secrets, 'export passphrase', TEST_KDF);
    const json = JSON.parse(text) as { secrets: { data: string } };
    json.secrets.data = flipBase64Byte(json.secrets.data, 0);
    expect(await decodeExport(JSON.stringify(json), 'export passphrase')).toBeNull();
  });

  it('throws ExportFormatError for other files and newer versions', async () => {
    await expect(decodeExport('not json', 'x')).rejects.toBeInstanceOf(ExportFormatError);
    const text = await encodeExport(secrets, 'export passphrase', TEST_KDF);
    const newer = { ...(JSON.parse(text) as object), version: 2 };
    await expect(decodeExport(JSON.stringify(newer), 'x')).rejects.toBeInstanceOf(
      ExportFormatError,
    );
  });
});
