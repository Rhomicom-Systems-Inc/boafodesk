# Spike: multi-window tabs

Pass mark (plan section 5, M0): move a terminal tab and an unsaved editor tab between windows without losing state.

Result: PASS on macOS arm64. `apps/desktop/e2e/spike-multiwindow.spec.ts` proves it against the built app. The spec takes about 9 seconds for both tests and passed on every run (6 runs in a row).

## Design

Each window is its own BrowserWindow with its own dockview layout. dockview popouts are not used. Live state never lives only in a renderer:

| State | Owner | How a tab finds it again |
|-------|-------|--------------------------|
| Shell process | `pty-host` utility process (node-pty) | `sessionId` in the tab state, then `pty:attach` |
| Recent shell output | Main, a 256 KB scrollback per session (`SessionTable`) | Returned by `pty:attach` |
| Unsaved text | Main, `BufferStore` (in memory for M0) | `bufferId` in the tab state, then `buffer:get` |

### Moving a tab

1. The source window calls `serialize()` on the tab instance. The tab becomes `{ id, kind, title, state }`, for example `{ kind: 'terminal', state: { sessionId } }`.
2. It calls `tab:transfer` with a target window id, or none for a new window.
3. Main checks that the target exists and is not the sender. For a new window it creates one. It queues the tab until the target renderer is ready, then sends `tab:adopt`. It brings the target to the front.
4. When `tab:transfer` succeeds, the source removes the panel and calls `dispose()`. If it fails, the tab stays and the status bar shows the error.
5. The target runs `kind.restore(state)`, adds a panel and calls `render()`. A terminal calls `pty:attach`, which moves output routing to the target window and returns the scrollback to repaint. A text tab calls `buffer:get`.

### Ready handshake

`did-finish-load` is too early: React has not yet mounted, so nothing listens for `tab:adopt`. Instead the workbench subscribes to `tab:adopt` and then calls `window:list`. Main treats a window's first `window:list` call as "ready" and flushes its queue. A reload clears the flag (`did-start-loading`). If the target window closes before it is ready, its queued tabs go back to the window they came from. This needed no new channel. A dedicated `window:ready` channel would be clearer (see below).

### Unsaved text and ordering

The text tab writes to main with `buffer:set` after 150 ms without typing. `serialize()` flushes a pending write first. That `buffer:set` goes out before `tab:transfer` on the same IPC pipe, and main handles both in order, so the target's `buffer:get` always sees the latest text.

### Terminal output and ordering

Main stores every chunk in the session's scrollback and forwards it only to the attached window. A terminal ignores `pty:data` until `pty:attach` returns. Everything earlier is in the scrollback, and main switches routing in the same step that takes the snapshot, so no output is lost or shown twice.

Only the attached window may write, resize or kill a session. Requests from other windows fail.

### Close versus move

`TabInstance.dispose()` never ends a live session (the contract says so), so both close and move call it. The difference is one extra step on close: if the instance has a `close()` method, the workbench calls it instead. The terminal's `close()` disposes the view and sends `pty:kill`. Moving never calls `close()`.

Dragging a tab inside one window can remove and re-add its panel in dockview. The workbench waits one tick after a panel is removed and tears the tab down only if the panel is really gone.

If a window closes with sessions still attached (for example, its last tab was moved and the window was closed before the target attached), those sessions wait 10 seconds for another window to attach, then are killed.

### pty-host

- Started by the terminal main module with `utilityProcess.fork` (`out/main/pty-host.js`, a second main-build entry in `electron.vite.config.ts`).
- Protocol over `process.parentPort`: `spawn`, `write`, `resize`, `kill`, `shutdown` from main; `spawned`, `spawnError`, `data`, `exit` back. Main checks the shape of every message.
- Default shell: `$SHELL` on macOS (as a login shell) and Linux, then `/bin/zsh`, `/bin/bash`, `/bin/sh`. On Windows, `pwsh.exe` on PATH, then `powershell.exe`.
- Shell environment: main's own environment minus `ELECTRON_*`, `NODE_OPTIONS` and `NODE_CHANNEL_*`, plus `TERM=xterm-256color` and `COLORTERM=truecolor`. Renderers can pass only `cols`, `rows` and `cwd`. A `cwd` that is not an existing folder falls back to the home folder.
- On shutdown main sends `shutdown`, waits up to 1 second for the process to exit, then kills it.
- If the process dies unexpectedly, every session ends with `pty:exit` (exit code -1) and main starts a new host, at most 3 times a minute.

## What was proven

The e2e spec, against the built app on macOS arm64:

- A terminal tab runs `echo pid-$$` and `echo spike-$((6*7))` and shows `spike-42`.
- A text tab gets unsaved text, and the tab shows the unsaved marker.
- The terminal moves to a new window and the text tab moves to that window.
- In the new window the terminal still shows `spike-42`. `echo again-$$` prints the same PID as before, so it is the same shell.
- The text tab still holds its text and is still marked unsaved.
- The text tab moves back to window 1 using only the keyboard (tab actions button, Enter, ArrowDown, Enter) and still holds its text.
- A second test: closing a terminal tab ends its shell process, and quitting the app ends the remaining shells.

Unit tests cover the scrollback ring buffer, the session routing table, shell and environment selection, the host protocol guards, tab serialization and restore, the buffer store and the translator.

## Limits found

- Not run on Windows or Linux. The shell choice for Windows is unit tested only.
- The pty-host crash restart is not covered by a test. Testing it needs a way to kill the utility process from a test, for example a test-only hook.
- The scrollback holds the raw output stream, not the screen. Full-screen programs that use the alternate screen will not repaint correctly after a move until they redraw. Trimming the oldest output can also cut an escape sequence in half, which may show a stray character at the top. M2 can replace this with a headless terminal in main that serializes the screen.
- Closing a text tab leaves its buffer in main until the app quits, because there is no `buffer:delete` channel.
- Moving the last tab out of a window leaves an empty window open.
- Tabs cannot be dragged between windows. dockview's drag and drop works inside one layout only, so moves go through the tab menu (button or right-click).
- dockview with `defaultRenderer: 'always'` keeps hidden tabs mounted. Hidden tabs are out of the accessibility tree, so tests must activate a tab before reading it.

## Contract and dependency changes to consider

None of these block the spike. Each has a local workaround.

- `TabInstance.close?(): void`: "the user closed the tab; end live sessions owned by main". The workbench duck-types it for now.
- `window:ready` event (renderer to main) to replace the `window:list` handshake.
- `buffer:delete` invoke channel.
- `packages/terminal/package.json` should list `zod` (tab state schema) and `electron` (main side, as a dev or peer dependency). Both resolve today only because node_modules is hoisted.
- `apps/desktop/tsconfig.web.json` now loads `vite/client` types so CSS imports from packages typecheck.
- `App.tsx` imports `registry` from `main.tsx`, which imports `App`. The cycle works, but passing the registry to `App` as a prop would be cleaner.
