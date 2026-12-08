// CI only: packaging config that signs the macOS app with a throwaway self-signed certificate,
// to test the hardened runtime, the entitlements and the nested signatures without any secret.
// scripts/mac-test-keychain.sh creates the certificate. Use it with:
//   electron-builder --dir --mac --arm64 --config build/ci-test-signing.ts
//
// Two differences from a Developer ID build, both forced by the self-signed certificate:
// - electron-builder only picks identities the system trusts, so this config selects ad-hoc
//   signing and its sign hook swaps in the test identity.
// - Library validation compares Team IDs, and only Apple-issued certificates carry one, so the
//   test entitlements add disable-library-validation. Release builds do not have that key.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Configuration, MacConfiguration } from 'electron-builder';
import { createConfig, HARDENED_ENTITLEMENTS } from '../electron-builder';

type CustomMacSign = Extract<NonNullable<MacConfiguration['sign']>, (...args: never[]) => unknown>;

const DISABLE_LIBRARY_VALIDATION = 'com.apple.security.cs.disable-library-validation';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Run scripts/mac-test-keychain.sh create first.`);
  return value;
}

/** The release entitlements plus disable-library-validation, written into release/. */
function testEntitlements(projectDir: string): string {
  const source = readFileSync(join(projectDir, HARDENED_ENTITLEMENTS), 'utf8');
  if (!source.includes('</dict>')) throw new Error(`${HARDENED_ENTITLEMENTS} has no <dict>`);
  mkdirSync(join(projectDir, 'release'), { recursive: true });
  const target = join(projectDir, 'release', 'entitlements.ci-test.plist');
  const extra = `    <key>${DISABLE_LIBRARY_VALIDATION}</key>\n    <true/>\n  </dict>`;
  writeFileSync(target, source.replace('</dict>', extra));
  return target;
}

export default function config(): Configuration {
  const identity = required('BOAFODESK_TEST_SIGN_IDENTITY');
  const keychain = required('BOAFODESK_TEST_SIGN_KEYCHAIN');
  const projectDir = process.cwd();
  const base = createConfig(process.env);
  const entitlements = testEntitlements(projectDir);

  const sign: CustomMacSign = async (options) => {
    // The signing library electron-builder itself uses, loaded from electron-builder's own
    // dependencies.
    const fromBuilder = createRequire(
      createRequire(join(projectDir, 'package.json')).resolve('app-builder-lib/package.json'),
    );
    const { signAsync } = fromBuilder('@electron/osx-sign') as {
      signAsync(options: object): Promise<void>;
    };
    await signAsync({ ...options, identity, keychain, identityValidation: false });
  };

  return {
    ...base,
    mac: {
      ...base.mac,
      identity: '-',
      hardenedRuntime: true,
      entitlements,
      entitlementsInherit: entitlements,
      notarize: false,
      // The self-signed certificate has no Apple timestamp.
      timestamp: 'none',
      sign,
    },
  };
}
