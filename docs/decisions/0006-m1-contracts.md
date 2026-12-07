# Decision record 0006: M1 contracts and dependencies

Date: 2026-12-07. Status: accepted. Chosen by: lead agent. Owner should review: yes, items 1, 3 and 6.

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 1 | Which files may a renderer read and write? | Any path, or only paths the user chose | Only paths the user chose: files and folders picked in a dialog, files dropped on a window, and anything inside an open project folder. Main checks every file channel against `PathAccess` (provided by `packages/files`). Markdown content is untrusted, so a script that slips past sanitizing must not be able to read `~/.ssh`. Grants persist across restarts so restored tabs reopen |
| 2 | How do dropped files get a path without letting a page grant itself any path? | A renderer channel that takes paths, or the preload turns `File` objects into paths | The preload. `grantDroppedFiles(files)` calls Electron's `webUtils.getPathForFile`, which returns an empty string for `File` objects a page made itself. The channel it uses, `file:grantDropped`, is refused when a renderer calls `invoke` (`preloadOnlyChannels`) |
| 3 | Mermaid version | 12.4 (latest), 11.17 | 11.17.2. Mermaid 12 depends on `elkjs`, licensed EPL-2.0 or GPL-3.0, which the license check rejects. 11.17 has no such dependency. Revisit if a later 12.x drops it |
| 4 | `khroma` (a Mermaid dependency) has no license field, so the checker guesses "MIT*" | Fail, or accept after checking | Accept. Its shipped license file is MIT. `scripts/license-check.mjs` now has a `REVIEWED` list keyed by exact `name@version`, so an upgrade must be checked again |
| 5 | Line endings inside the app | Keep them in the text, or convert to LF on read and back on write | LF inside the app, converted back on write. A file with mixed endings is saved with the more common one. CodeMirror and Milkdown both work on LF text |
| 6 | Hot exit for clean files | Copy every open document to main, or only unsaved ones | Only unsaved ones. A clean document is read from disk again on restore, so a 50 MB log is not copied through IPC and into backups |
| 7 | How packages reach workbench features (open a file, quick pick, status bar, settings) | Import the workbench, or receive a services object | A `WorkbenchServices` object in `TabContext.services`, in `Command.run(context)` and in sidebar views. Packages stay independent of `packages/workspace` |
| 8 | Which tab kind opens a file | Hard-coded in the workbench, or registered | Registered: `registerFileHandler({ kindId, extensions, priority, maxBytes })`. Markdown claims `.md` and `.markdown` up to 5 MB, the code editor claims every file at a lower priority, so a large Markdown file opens in the code editor |
| 9 | Main modules that need another module (search needs path checks) | Import across packages, or a service lookup | `MainRegistry.provide()` and `service()`, typed by `MainServices` in the contracts |
| 10 | Where the shared document logic (load, save, buffer sync, watch) lives | In each editor, or one class | One class, `TextDocument` in `packages/files`, used by the code and Markdown editors |
