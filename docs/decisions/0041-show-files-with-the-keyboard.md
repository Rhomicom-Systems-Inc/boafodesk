# Decision record 0041: Show files while moving through the file tree with the keyboard

Date: 2026-12-20. Status: accepted. Chosen by: the owner (request to show each file in the shared tab while the up and down arrow keys move through the Files sidebar), details by the consultant model. Owner should review: rows 1, 2 and 4.

The shared tab from [record 0040](0040-preview-tabs.md) changed only on a click, Enter or Space. A file reached with the keyboard now shows there too, and the focus stays in the tree so the next key keeps moving. This adds to row 2 of record 0040. The rest of that record still holds.

| # | Question | Options | Choice and reason | Owner should review |
| --- | --- | --- | --- | --- |
| 1 | Which keys show a file | Up and Down only; every key that moves to a file | Every key that moves to a file: Up, Down, Home, End, Right into a folder, and typing letters of a name. One rule is easier to learn. Moving to a folder changes nothing. | yes |
| 2 | A setting of its own | Yes; no | No. Reuse one tab for files opened from Files controls it. With that setting off, the keys only move, since each file would otherwise leave a tab behind. | yes |
| 3 | When the file opens | At once; after a short wait | 150 ms after the last key, so holding a key down does not load every file it passes. | no |
| 4 | Where the focus goes | Into the file; stays in the tree | Stays in the tree. Enter or Space moves it into the file. An encrypted PDF shows its password field without taking the focus. | yes |
| 5 | A file that is already open | Open it again; show its tab | Its tab is shown if it is in the active group. If it is open only in another group, nothing happens, because the files after it would then open in that group. | no |
| 6 | When the shared tab cannot be replaced | Open another tab; do nothing | Nothing happens. A click or Enter still opens the file next to it, as in row 5 of record 0040. | no |
| 7 | A file that cannot be opened | Show a message; stay silent | Silent, with a line in the log. A message for each file passed would be noise, and Enter shows it. | no |
| 8 | A slow file check that ends late | Show the file anyway; drop it | Dropped if the user opened another file or chose another tab in the meantime. | no |
