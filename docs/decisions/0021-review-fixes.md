# Decision record 0021: theme transparency and review fixes

Date: 2026-12-10. Status: accepted. Chosen by: Claude, the last row with the consultant model. Owner should review: yes.

Choices made on the owner's behalf while adding the transparency setting and fixing the bugs found in a full review of the app.

| # | Question | Options | Choice and reason |
| --- | --- | --- | --- |
| 1 | How transparency works | Lower the opacity of the whole window, or lower the alpha of the theme's background colors over the native window material | Lower the alpha of the background colors (`ui.transparency`, 0 to 80 percent, empty keeps each theme's own look). Text keeps full opacity, so contrast checks still hold. The native material (macOS vibrancy, Windows Mica) shows through. The setting has no effect where the window has no material (Linux), in high contrast, or when the system asks for reduced transparency |
| 2 | How the user sees why a request failed | Pass every main-process error message to the renderer, or only messages written for the user | Only messages written for the user. Main throws `UserFacingError` (contracts) where the message is meant to be read. The IPC router passes those through and keeps "Request failed for <channel>" for everything else, so file paths and stack details of unexpected errors stay in the log |
| 3 | File errors from transfers | Map Node error codes to short sentences, or show the raw message | Node codes (ENOENT, EACCES, EEXIST, ENOTEMPTY, ENOSPC) become short sentences. Other messages from the engine or the server are shown as they are, because they name only the user's own files |
| 4 | FTP rename onto an existing name | Let the server decide, or check first | Check first and refuse. Many FTP servers replace the target on RNTO without asking |
| 5 | A clean tab whose file changes on disk | Reload silently, keep the prompt, or keep the prompt except for the app's own writes | Keep the prompt the plan asks for ("prompt on external changes"). Files written by Replace all in project search are marked as the app's own write (`ownWrite` on `file:changed`, matched by modified time), and an open tab without unsaved changes takes that text without asking. Chosen with the consultant model (Fable 5.2): a silent reload for every outside change would change planned, tested behavior and belongs in a plan change |
