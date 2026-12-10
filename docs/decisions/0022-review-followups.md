# Decision record 0022: follow-ups from the full review

Date: 2026-12-10. Status: accepted. Chosen by: the consultant model (Fable 5.2), asked by Claude, except where a row says otherwise. Owner should review: yes, for rows A1, A5, C and F.

Record 0021 fixed the bugs found in a full review of the app. These are the questions that review left open.

| # | Question | Options | Choice and reason | Owner should review |
| --- | --- | --- | --- | --- |
| A1 | Does a check the user asks for run when "updates.enabled" is off? | Refuse, or run it | Run it. The setting controls background checks only. A person who asks to check expects an answer. Builds that never check (Flatpak, development builds) refuse with a message that says why | yes |
| A2 | How the application menu in main runs a renderer command | A new IPC event per menu item, or one `app:command` event | One `app:command` event whose `commandId` is a closed list (`MENU_COMMAND_IDS` in contracts: `updater.check`, `settings.open`). The renderer cannot be asked to run an arbitrary command | no |
| A3 | Where Check for Updates and Settings appear in the menu | App menu only, or per platform | macOS app menu: About, Check for Updates…, Settings…, then the standard items. Windows and Linux: Settings in the File menu, Check for updates in the Help menu. No keyboard shortcuts, so the menu still claims no keys (chosen by Claude, to keep the existing test that guards this) | no |
| A4 | What the update notice shows for a manual check | Only "update available", as for background checks, or progress and the result | Progress ("Checking for updates…"), "Boafodesk is up to date." with a Dismiss button, and errors, only for a check the user asked for. The banner returns to normal after the result. Background checks stay quiet unless there is something to install | no |
| A5 | The setting's name and place | Keep "Updates enabled", or rename | "Check for updates automatically", shown in a new Updates section of Settings. The setting definition moved to contracts so main and the renderer register the same one | yes |
| B | Keeping the file tree current | A file watcher on every folder, refresh on save, or refresh on request and on window focus | A Refresh button in the file tree, a "Files: Refresh" command, and a refresh 300 ms after the window gains focus. No watcher (cost on large folders) and no refresh on save. Known gap: a file created with Save As in an open folder appears only after the next focus change or Refresh | no |
| C | A damaged SSH profiles file | Fail every time, silently start empty, or move it aside | Move the damaged file to `ssh-profiles.json.corrupt-<time>` and report it once, then start with an empty list. A read error, or a file from a newer version, is reported and the file is left alone. Before profiles that fail validation are dropped on the next save, the file is copied to `.bak` | yes |
| D | Ctrl+B in a Markdown tab | Toggle the sidebar, or make text bold | Bold, as in every Markdown editor. The user guide says to toggle the sidebar from the command palette there | no |
| E | Closing the last tab of a window | Close the window too, or keep an empty window | Keep the empty window. Ctrl+W again closes it | no |
| F | Glass themes look solid in background macOS windows | Accept it, or keep the material active | Set `visualEffectState: 'active'` on macOS windows. Needs a manual check on macOS: open two windows with a glass theme and confirm the one behind still shows the material | yes |
| G | Attaching a renderer to a window id | Add a check on attach, or keep it | Keep it. The window id comes from the IPC sender, not from the renderer, and `requireAttached` guards every later call | no |
| H | Split right on a group with one tab | Refuse, or create an empty group | Keep creating the empty group. It is a place to drop or open a tab | no |
| I | The unused `reopenNeeded` appearance field | Keep it for later, or remove it | Remove it. Theme and transparency changes apply live, so nothing sets it | no |
| J | Transparency for the terminal | Let the terminal follow the transparency setting, or keep it opaque | Keep it opaque. Text over a see-through background is harder to read | no |
| K | Three suspected bugs from the review | Fix on suspicion, or probe first and fix what reproduces | Probe first, against the built app (results below) | no |

## Risks noted with these choices

- With the update mode set to download (Windows, AppImage) and background checks off, a manual check that finds a new version still downloads it, as a background check would.
- On macOS with no windows open, choosing Check for Updates or Settings from the app menu opens the windows again and does nothing else. Choose the item again once a window is open.
- The Windows and Linux menu bar is visible by default: main sets the application menu and nothing hides it (`autoHideMenuBar` is not used). This was checked in the code only, not on Windows or Linux.
- In Flatpak and development builds the "Check for updates automatically" setting has no effect, because those builds never check.
- A re-check while an update downloads or waits to install returns the current state instead of starting over.

## Probe results for row K

Each probe ran with Playwright against the built app on macOS. The probes are not part of the test suite.

- Typewriter mode overshoot (focus mode and typewriter mode on, 60 paragraphs, bursts of 20 quick ArrowDown presses): does not reproduce. After each burst the caret line sits within 10 px of the middle of the editor.
- Focus after Go to line following Replace all in the code find panel: does not reproduce. After Replace all, Ctrl+G and a line number move the cursor to that line and focus the editor, and typing goes there. On macOS Cmd+G is Find next in the find panel, and Go to line stays on Ctrl+G.
- Replace all in Find in files reloading an open tab without unsaved changes: reproduces when the project folder is reached through a symlink (for example macOS `/var`, which leads to `/private/var`). Replace all reported the write by the file's real path, the tab watched the symlinked path, so the change was not marked as the app's own and the tab asked to reload. Fixed: the file watcher now matches the app's own writes by where the path leads. A unit test covers it, and the probe passes after the fix.
