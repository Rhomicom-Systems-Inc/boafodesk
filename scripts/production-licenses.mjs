// Shared helper to collect production dependency license metadata for apps/desktop.
import { resolve } from 'node:path';
import { init } from 'license-checker-rseidelsohn';

// Packages whose package.json has no license field, checked by hand against
// the license file they ship. Keyed by exact name@version, so an upgrade has
// to be checked again.
export const REVIEWED = new Map([['khroma@2.1.0', 'MIT']]);

export function licenseText(licenses) {
  if (Array.isArray(licenses)) return `(${licenses.join(' OR ')})`;
  return String(licenses ?? 'UNKNOWN');
}

export function collectProductionLicenses(root) {
  return new Promise((resolvePromise, reject) => {
    init(
      { start: resolve(root, 'apps/desktop'), production: true, excludePrivatePackages: true },
      (error, packages) => (error ? reject(error) : resolvePromise(packages)),
    );
  });
}
