/**
 * electron-builder `afterPack` hook: flips the Electron fuses of the packaged
 * app. Fuses are switches inside the Electron binary that turn off ways of
 * running code the app never needs.
 *
 * electron-builder runs this after the app folder is complete and before it
 * signs it, so a real signature (M5) always covers the flipped binary.
 *
 * What the fuses require from the build configuration:
 * - `asar: true`. The app only loads from `app.asar`, and its hash must match
 *   the one electron-builder embeds (Info.plist on macOS, a resource in the
 *   .exe on Windows). Do not set `disableAsarIntegrity`. Linux has no asar
 *   integrity check, so that fuse does nothing there.
 * - Nothing may start the app binary as plain Node.js. `child_process.fork()`
 *   and ELECTRON_RUN_AS_NODE stop working. Use `utilityProcess.fork()`.
 * - Do not also set `electronFuses` in the electron-builder configuration.
 */

const EXPECTED_FUSES = {
  RunAsNode: false,
  EnableCookieEncryption: true,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  EnableEmbeddedAsarIntegrityValidation: true,
  OnlyLoadAppFromAsar: true,
};

/**
 * A universal macOS build packs x64 and arm64 into two temporary folders,
 * merges them, and calls this hook for all three. Only the merged app is
 * handled. The merged binary holds both halves, so flipping there covers
 * both, and signing the halves first could add files that differ between
 * them and fail the merge.
 */
function isUniversalTempPass(appOutDir, isUniversal) {
  return !isUniversal && /-(x64|arm64)-temp$/.test(appOutDir);
}

function appBinaryPath(path, context) {
  const { appOutDir, electronPlatformName, packager } = context;
  const productFilename = packager.appInfo.productFilename;
  switch (electronPlatformName) {
    case 'darwin':
    case 'mas':
      return path.join(appOutDir, `${productFilename}.app`);
    case 'win32':
      return path.join(appOutDir, `${productFilename}.exe`);
    case 'linux':
      return path.join(appOutDir, packager.executableName);
    default:
      throw new Error(`after-pack: unsupported platform "${electronPlatformName}"`);
  }
}

module.exports = async function afterPack(context) {
  const path = await import('node:path');
  const { Arch } = await import('electron-builder');
  const { flipFuses, getCurrentFuseWire, FuseState, FuseVersion, FuseV1Options } =
    await import('@electron/fuses');

  const { appOutDir, electronPlatformName, arch } = context;
  const isMac = electronPlatformName === 'darwin' || electronPlatformName === 'mas';
  if (isMac && isUniversalTempPass(appOutDir, arch === Arch.universal)) return;

  const binary = appBinaryPath(path, context);
  const config = { version: FuseVersion.V1, strictlyRequireAllFuses: false };
  for (const [name, enabled] of Object.entries(EXPECTED_FUSES)) {
    config[FuseV1Options[name]] = enabled;
  }
  // Changing the binary breaks the ad-hoc signature Electron ships with, and
  // Apple Silicon refuses to start an app whose signature is broken. Sign
  // again ad hoc here, so the app runs even when electron-builder is set up
  // not to sign. A later real signature replaces this one. Mac App Store
  // builds are always signed later and must not be signed ad hoc.
  config.resetAdHocDarwinSignature =
    electronPlatformName === 'darwin' && process.platform === 'darwin';

  await flipFuses(binary, config);

  const wire = await getCurrentFuseWire(binary);
  for (const [name, enabled] of Object.entries(EXPECTED_FUSES)) {
    const state = wire[FuseV1Options[name]];
    if (state === FuseState.REMOVED) continue;
    if (state !== (enabled ? FuseState.ENABLE : FuseState.DISABLE)) {
      throw new Error(`after-pack: fuse ${name} is not ${enabled ? 'on' : 'off'} in ${binary}`);
    }
  }
};
