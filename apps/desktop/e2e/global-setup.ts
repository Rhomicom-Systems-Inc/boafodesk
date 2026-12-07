import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * Builds the app once before the tests. Set KENTEDESK_E2E_SKIP_BUILD=1 to
 * reuse the existing `out/` folder, for example when CI built it in an
 * earlier step.
 */
export default function globalSetup(): void {
  if (process.env['KENTEDESK_E2E_SKIP_BUILD'] === '1') return;
  execFileSync('pnpm', ['exec', 'electron-vite', 'build'], {
    cwd: resolve(__dirname, '..'),
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}
