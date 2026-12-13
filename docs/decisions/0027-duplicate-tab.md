# Decision record 0027: Duplicate tab

Date: 2026-12-13. Status: accepted. Chosen by: the owner approved the scope (rows 1 to 3). Claude settled rows 4 to 7 while building it. Owner should review: yes, for rows 5 and 6. No for the rest.

Version 0.8.3 adds Duplicate to the tab menu and the command palette (Duplicate tab) for local terminal and SSH tabs. The copy opens right after the original in its group.

| # | Question | Options | Choice and reason | Owner should review |
| --- | --- | --- | --- | --- |
| 1 | How an SSH duplicate reaches the server | A second shell channel on the same connection, or a new connection | A new connection to the same saved session or quick-connect target, with the same user, key, jump hosts and saved vault credentials. A shared connection ties the two tabs' lifetimes together: closing, reconnecting or losing one would end the other. Host key checks and any interactive or two-factor prompts run as for any connection | no |
| 2 | How the SSH duplicate lands in the original's remote folder | Typed `cd` command, or a server-side start folder | A typed `cd` once the new shell is ready. SSH has no portable way to start a shell in a folder. The folder comes from the original shell's OSC 7 report, which anything printed to the terminal can fake, so `remoteCdCommand` (`packages/ssh/src/renderer/remote-cd.ts`) single-quotes it and turns each embedded single quote into `'\''`. It accepts only absolute paths (no leading `-`) and refuses control characters, DEL, C1 controls and the Unicode line separators, so no newline or ESC can end the line. The command is at most 4,000 characters. A refused folder is not sent and the tab says so | no |
| 3 | Port forwards on an SSH duplicate | Copy them, or leave them out | Leave them out. The original holds their local ports, so copies would fail to bind. `ssh:connect` gains `forwards: false`, which the duplicate tab sends on every connect, reconnects included | no |
| 4 | Where a local duplicate's folder comes from | The renderer's last OSC 7 report, or main | Main, through a new `pty:cwd` channel that reuses the restore code's `sessionCwd`: the last OSC 7 report, else the shell process's folder (macOS and Linux), else the folder the tab started in. The renderer falls back to the folder it knows when the shell has ended or the call fails. The shell id is copied as is, so a shell picked with New terminal with shell... or a WSL distribution stays the same | no |
| 5 | Characters that are special inside single quotes in shells other than POSIX ones | Quote for POSIX shells only, or also refuse those characters | Also refuse them. The duplicate cannot tell which login shell the server runs. A backslash escapes a quote inside single quotes in fish, so `\'` there could end the quoting and run the rest. `!` triggers history expansion inside single quotes in csh and tcsh. PowerShell treats the curly single quotes U+2018 to U+201B as quotes. Folders with any of these are not sent. A PowerShell login shell on a server that reports POSIX folders with a plain `'` in them is still not safe, since PowerShell does not read `'\''` as an escaped quote. PowerShell does not send OSC 7 by default, and refusing every `'` would break folders such as "Bob's files" in the shells most servers run | yes |
| 6 | Start folder recorded for a WSL shell opened without a folder | The Windows profile folder, as before, or none | None. Main used to record the Windows profile folder, so a duplicate, and a restore after a restart, would start the distribution in `/mnt/c/Users/...` instead of its own home. This also changes restore for such tabs | yes |
| 7 | When the SSH duplicate sends `cd` | On the first ready status, or on every ready | Once. The folder is kept in the tab state (`startFolder`) until it is sent, so it survives a move to another window before the connection is ready, then it is removed. A later reconnect starts in the login folder | no |

## Not carried over

Running programs, shell variables, aliases, history, scrollback and activated environments. A duplicate is a new shell. The user guide says so in its Terminals and SSH sections.

## Update in 0.8.4

2026-12-13: a duplicate now keeps a name the user gave the original tab (Rename tab), for local terminal and SSH tabs. The workbench copies the name when it opens the copy, so neither tab kind needed a change. A tab with no name of its own still gets the automatic name. Row 7 is unchanged: an SSH copy that reconnects starts in the login folder, and the user guide now says so.
