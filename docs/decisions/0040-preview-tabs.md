# Decision record 0040: Preview tabs for files opened from the file tree

Date: 2026-12-20. Status: accepted. Chosen by: the owner (request to open files from the Files sidebar in one shared tab until a file is opened in a new tab or kept open), details by the consultant model. Owner should review: rows 1, 2 and 8.

Clicking through a folder used to leave one tab per file behind. A file clicked in the file tree now opens in a preview tab, and the next one takes its place. The tab is an ordinary tab with a flag on it, so every viewer and editor works in it without changes.

| # | Question | Options | Choice and reason | Owner should review |
| --- | --- | --- | --- | --- |
| 1 | On or off by default | Off; on | On, as the owner asked for this behavior. The setting `workspace.tabs.preview` turns it off, and turning it off keeps any preview tab that is open. | yes |
| 2 | Which ways of opening a file use the preview tab | File tree only; also find in files, the command palette, Open file and files from the OS | Click, Enter and Space in the file tree only. The other ways name one file on purpose. They open an ordinary tab, or keep the preview tab if it already shows that file. | yes |
| 3 | How many preview tabs | One per window; one per group | One per group, so a split view can browse on one side without closing a file on the other. | no |
| 4 | What keeps a tab | Keep open only; also signs that the user wants the file | Double-click on the tab or the file, Open in new tab, Keep open, the command Keep tab open, a first unsaved change, rename, drag to another place, split, and a move to another window. Moving a whole group of several tabs does not count. | no |
| 5 | When the preview tab is not replaced | Always replace, with a question; never replace a tab that could lose something | A tab with unsaved changes, with an error, or of a kind that can have something running is kept, and the new file opens next to it. Opening a file never asks a question. | no |
| 6 | How a tab is replaced | Load the new file into the same tab; open a new tab in its place, then close the old one | Open, then close. Each kind then starts and ends as usual, and the group never runs empty. | no |
| 7 | Quick clicks on several files | Open each; open the last | Only the last one opens, whatever order the file checks finish in. A request for a lasting tab is never dropped. | no |
| 8 | What is lost when a tab is replaced | Remember it per file; accept the loss | Accepted: scroll position, selection, folds, undo history, tree expansion, media position, binary view offset, and permission for an HTML page to load remote content. Keep the tab to keep these. | yes |
| 9 | After a restart | Keep every tab; restore the flag | The flag is restored, except on a tab with unsaved changes. A file deleted on disk counts as unsaved, so its tab stays too. | no |
| 10 | How the tab looks | Icon; italics | Italic title and a tooltip. The tab's accessible description says "Reused for the next file". The word "preview" is left out of the interface because the HTML preview already uses it. | no |
