import { cpSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';

// Workspace packages ship TypeScript source, so they are bundled, not externalized.
const workspacePackages = [
  '@boafodesk/apiclient',
  '@boafodesk/contracts',
  '@boafodesk/editor-code',
  '@boafodesk/editor-md',
  '@boafodesk/files',
  '@boafodesk/netscan',
  '@boafodesk/search',
  '@boafodesk/speed',
  '@boafodesk/ssh',
  '@boafodesk/storage',
  '@boafodesk/terminal',
  '@boafodesk/transfer',
  '@boafodesk/ui',
  '@boafodesk/vault',
  '@boafodesk/viewers',
  '@boafodesk/vnc',
  '@boafodesk/workspace',
];

/** The pdf.js data folders main serves over `viewer:pdf:asset` (packages/viewers). */
export const PDFJS_ASSET_FOLDERS = ['cmaps', 'standard_fonts', 'wasm'] as const;

/**
 * Files never copied. QuickJS is the engine pdf.js's scripting sandbox runs
 * PDF JavaScript in, and the app never runs a PDF's scripts.
 */
export function isPdfjsAssetExcluded(name: string): boolean {
  return /quickjs|sandbox/i.test(name);
}

/** The installed pdfjs-dist package folder, as the viewers package resolves it. */
export function pdfjsPackageDir(): string {
  const viewers = createRequire(resolve(__dirname, '../../packages/viewers/package.json'));
  return dirname(viewers.resolve('pdfjs-dist/package.json'));
}

/**
 * Copies pdf.js's data folders into `target`, replacing an earlier copy. The
 * packaged app leaves the pdfjs-dist package out (electron-builder.ts), so
 * main reads these from the build output instead.
 */
export function copyPdfjsAssets(sourceDir: string, target: string): void {
  rmSync(target, { recursive: true, force: true });
  for (const folder of PDFJS_ASSET_FOLDERS) {
    cpSync(resolve(sourceDir, folder), resolve(target, folder), {
      recursive: true,
      dereference: true,
      filter: (source) => !isPdfjsAssetExcluded(basename(source)),
    });
  }
}

function pdfjsAssets(): Plugin {
  return {
    name: 'boafodesk-pdfjs-assets',
    apply: 'build',
    closeBundle() {
      copyPdfjsAssets(pdfjsPackageDir(), resolve(__dirname, 'out/pdfjs'));
    },
  };
}

export default defineConfig({
  main: {
    plugins: [pdfjsAssets()],
    build: {
      externalizeDeps: { exclude: workspacePackages },
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          // The terminal package's utility process, loaded by path at runtime.
          'pty-host': resolve(__dirname, '../../packages/terminal/src/pty-host.ts'),
          // Utility process for SSH connections, forwards, SFTP, FTP and the transfer queue.
          'remote-host': resolve(__dirname, 'src/main/remote-host.ts'),
          // Utility process for live throughput, network probes and (M5) the IP scanner.
          'net-host': resolve(__dirname, 'src/main/net-host.ts'),
          // The netscan package's utility process for scan probes, loaded by path at runtime.
          'scan-host': resolve(__dirname, '../../packages/netscan/src/scan-host.ts'),
          // The apiclient package's utility process for API requests and spec fetches.
          'api-host': resolve(__dirname, '../../packages/apiclient/src/api-host.ts'),
          // The apiclient package's utility process for parsing one spec, forked per job.
          'api-spec-host': resolve(__dirname, '../../packages/apiclient/src/api-spec-host.ts'),
          // The search package's worker thread, loaded by path at runtime.
          'search-worker': resolve(__dirname, '../../packages/search/src/worker.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: { exclude: [...workspacePackages, 'zod'] },
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          // Preload of the hidden speed-test page (packages/speed).
          'speed-runner': resolve(__dirname, 'src/preload/speed-runner.ts'),
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [react()],
    resolve: { dedupe: ['react', 'react-dom'] },
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          // The hidden speed-test page (packages/speed).
          'speed-runner': resolve(__dirname, 'src/renderer/speed-runner.html'),
        },
      },
    },
  },
});
