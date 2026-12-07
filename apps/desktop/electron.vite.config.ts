import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// Workspace packages ship TypeScript source, so they are bundled, not externalized.
const workspacePackages = [
  '@kentedesk/contracts',
  '@kentedesk/editor-code',
  '@kentedesk/editor-md',
  '@kentedesk/files',
  '@kentedesk/search',
  '@kentedesk/ssh',
  '@kentedesk/storage',
  '@kentedesk/terminal',
  '@kentedesk/transfer',
  '@kentedesk/ui',
  '@kentedesk/vault',
  '@kentedesk/workspace',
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
          // The SSH package's utility process for connections, forwards and SFTP.
          'remote-host': resolve(__dirname, '../../packages/ssh/src/host/remote-host.ts'),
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
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [react()],
    resolve: { dedupe: ['react', 'react-dom'] },
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') },
      },
    },
  },
});
