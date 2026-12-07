# Decision record 0002: M0 toolchain choices

Date: 2026-12-07. Status: accepted. Chosen by: lead agent. Owner should review: no, except item 2.

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 1 | TypeScript version | 7.0 (native compiler), 6.0 | 6.0.3. typescript-eslint 8.74 supports TypeScript below 6.1 only. Revisit when it supports 7 |
| 2 | pnpm node_modules layout | isolated (default), hoisted | `node-linker=hoisted`. electron-builder collects and packages a flat `node_modules` most reliably, and native modules need to be found next to the app. Cost: packages can import dependencies they do not declare. ESLint and review catch that |
| 3 | Electron version | 45 (current stable), 44 | 45.6.1, the current stable line |
| 4 | Native modules per runtime | Rebuild for Electron after install, or use Node-API builds | better-sqlite3 13 and node-pty 1.1 load unchanged in both Node 24 and Electron 45 [Verified on macOS arm64], so there is no per-ABI rebuild. Vitest runs under plain Node |
| 5 | node-pty spawn failures on macOS | Rebuild from source, fix permissions | `scripts/postinstall.mjs` restores the execute bit on node-pty's `spawn-helper`, which pnpm's extraction drops. The same script runs Electron's binary download when pnpm skipped it |
| 6 | How a renderer learns its window id | Command-line argument, async call, one sync call | One synchronous IPC call from the preload at startup. Window ids are only known after the window exists, so an argument would have to guess |
| 7 | How tab kinds render | React component, plain DOM element | A plain DOM element (`render(host, state, context)`). xterm.js, CodeMirror and Milkdown are DOM libraries, and the tab system stays framework-neutral for the future plugin seam |
| 8 | jsdom version | 31 (latest), 29 | 29.1.1. jsdom 30 and 31 need Node 24.15 or later. 29 supports Node 22.13 and 24.0 onward |
