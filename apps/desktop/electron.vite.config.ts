import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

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

export default defineConfig({
  main: {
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
