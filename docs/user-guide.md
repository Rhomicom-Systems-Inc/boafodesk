# Boafodesk user guide

Boafodesk is one desktop app for writing, coding, terminals, remote servers, file transfer and network checks. Everything opens as a tab, and all tabs come back after a restart.

This guide describes the app as of version 0.8.14. Shortcuts are written for Windows and Linux. On macOS, use Cmd where the guide says Ctrl, except for shortcuts that say Ctrl on every platform (noted where they appear).

Screenshots follow your system's light or dark setting. They are made with fixed sample data by `pnpm docs:screenshots`. System dialogs, such as file pickers and the macOS Local Network prompt, are not shown.

## Install

Download the installer for your system from the GitHub release page. Check it against the release's SHA256SUMS file before you run it.

Releases are not signed yet, so macOS and Windows warn on the first launch. [Installing unsigned releases](install-unsigned.md) explains each warning, what to click and how to check a download.

The Flatpak build is a test build. It has no local terminals (because a Flatpak sandbox cannot start shells on the host), no automatic update checks, and hides Traceroute when the sandbox lacks the command. SSH tabs and the rest of the tools work. See [Flatpak](#flatpak).

## Tabs, splits and windows

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/tabs-and-splits-dark.png">
  <img src="images/user-guide/tabs-and-splits-light.png" alt="A window split into two groups: a Markdown document on the left and two code tabs on the right.">
</picture>

- Every tool opens as a tab. Drag a tab to reorder it, to split the view, or out of the window to give it its own window.
- Split right (Ctrl+\\) and Split down divide the current group. Focus next group and Focus previous group move between them.
- When tabs do not fit in one row, the tab strip wraps onto more rows. Turn this off, or set the most rows, under Settings, or use Toggle tab wrapping. Whenever a group has two or more tabs, the All tabs button at the end of the tab strip lists every tab in the group (whether wrapping is on or off). The strip scrolls to keep the active tab in view. If you scroll the strip yourself, it stays where you left it until you switch tabs.
- Files you click in the file tree share one tab, whose name is in italics. The next file you click takes its place. Moving to a file with the keyboard, such as with the Up and Down arrow keys, shows it in the same tab while the focus stays in the tree, so you can look through a folder quickly. Press Enter to go into the file. To keep a file open, double-click it in the tree or double-click its tab, or use Open in new tab (right-click the file), Keep open (the tab's menu) or Keep tab open (command palette). Editing the file, renaming the tab, or dragging it to another place also keeps it. Each group in a split view has its own shared tab. Files opened any other way, such as with Open file or from search results, always get their own tab. To give every file its own tab, turn off Reuse one tab for files opened from Files under Settings. The arrow keys then only move through the tree.
- Rename tab (right-click a tab, or the command palette for the active tab) gives a tab a name of your own, such as "Build server" for a terminal. The name stays when the shell or program in the tab sets its own title, and it comes back after a restart and when the tab moves to another window. While an SSH tab has its own name, its connection state shows only in the bar above the terminal. To go back to the automatic name, choose Rename tab again and pick Use the automatic name.
- Duplicate (right-click a terminal or SSH tab, or Duplicate tab in the command palette for the active tab) opens a copy right after it. If you renamed the tab, the copy has the same name. See [Terminals](#terminals) and [SSH](#ssh) for what the copy carries over.
- Right-click a tab for Close others, Close to the left, Close to the right and Close all. If any of those tabs has unsaved changes, a running program, a connected SSH session, an active transfer, an open VNC connection or a running Network tools check, one confirmation lists all of them before anything closes.
- Merge all windows (Window menu or command palette) moves every tab from the other windows into the current one and closes the empty windows. Terminals, SSH sessions and unsaved edits move with their tabs. Split layouts in the other windows are not kept.
- Every pane has a right-click menu. Shift+F10 or the menu key opens it from the keyboard.
- Close tab is Ctrl+W. Toggle sidebar is Ctrl+B. Toggle distraction-free mode is Ctrl+Alt+F. In a Markdown tab Ctrl+B makes text bold, so toggle the sidebar from the command palette there.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/tab-menu-dark.png">
  <img src="images/user-guide/tab-menu-light.png" alt="The tab menu open on a terminal tab renamed to weather-api dev, with Duplicate and Rename tab among the close and move actions.">
</picture>

### Session restore

When you quit, the app saves every window, tab and split. On the next launch they come back:

- Editor tabs reopen their files. Unsaved changes are kept in a backup and restored even after a crash.
- Local terminals reopen in their last folder with their scrollback. Scrollback is encrypted, because it can hold secrets. You can turn this off with `terminal.restoreScrollback` in `settings.json` (no Settings tab control yet).
- SSH, transfer and VNC tabs come back as placeholders with a Reconnect button. API spec tabs wait until you press Reload. The app never reconnects to a server by itself.

## Opening and saving files

- The File menu holds a New submenu with 11 tab types (Markdown, Code file, Terminal, SSH session, Transfer, VNC connection, API request, API spec, Speed dashboard, IP Scanner and Network tools; macOS uses title casing such as Code File and SSH Session), Open file…, Open recent, Add project folder…, Connect to…, SSH quick connect…, Save, Save as…, Save all and Close tab. On macOS it sits between the app menu and Edit. On Windows and Linux, File also includes Settings and Quit.
- Inside the window, the bottom of the left Activity Bar holds quick-action icon buttons for New (which opens a 12-item grouped menu including SSH quick connect…), Open file, Connect to… and Open settings. Each tab group header also has a + (New tab) button next to All tabs.
- On Windows the menus (File, Edit, Window and Help) open from the menu button at the left of the title bar, or with F10. F10 in a terminal goes to the program running there, so click the button instead.
- Open file (Ctrl+O) opens one or more files as tabs without a project folder. Dropping files on a window does the same.
- Open recent lists the last 15 files you opened, newest first, with their full paths. It is also in the command palette as Open recent file. A file that is no longer on disk is taken off the list when you pick it. Clear recently opened (labeled Clear Menu on macOS) empties the list. To stop keeping the list, turn off Remember recently opened files under Settings, Files, which also clears it. On macOS the list also shows in the Dock menu.
- Save all saves every tab with unsaved changes. An untitled tab asks where to save it, one at a time, and Cancel skips that tab.
- Right-click a tab, or a file or folder in the file tree, for Reveal in Finder (Show in folder on Windows and Linux) and Copy path. Right-click a file or a tab that shows one for Open with..., which lists every kind of tab that can show it. Open with... is also in the command palette.
- Files you open from your file manager or with the app's name on the command line open as tabs in the running window. On macOS the installer lists the app under Open With for Markdown, plain text, log, JSON, YAML, TOML, INI, CONF, CSV and XML files, and the .deb, .rpm and Flatpak packages do the same on Linux (without an INI MIME type). It never becomes the default app for these types unless you choose it. The Windows installer and the AppImage register no file types, so use Open With and pick the app, or Open file.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/new-menu-dark.png">
  <img src="images/user-guide/new-menu-light.png" alt="The grouped New tab menu open from the bottom utility rail of the Activity Bar, listing Markdown, Code file, Terminal, SSH, Transfer, VNC, API, Speed, Scanner and Network tools.">
</picture>

## Command palette and search

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/command-palette-dark.png">
  <img src="images/user-guide/command-palette-light.png" alt="The command palette filtered to commands that contain the word split.">
</picture>

- Show command palette: Ctrl+Shift+P. Every command in the app is listed here, with its shortcut.
- Go to file: Ctrl+P. Type part of a file name. Add `:line` to jump to a line, start with `@` for a symbol in the current file, or start with `>` for commands.
- Go to symbol in file: Ctrl+Shift+O.
- Find in files: Ctrl+Shift+F. Searches the project folders, with optional regular expressions, and can replace across files.
- Add project folder (File > Add project folder…, the Add folder button in the Files sidebar, or the command palette) adds a folder to the file tree in the sidebar.

## Markdown editor

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/markdown-dark.png">
  <img src="images/user-guide/markdown-light.png" alt="A rendered Markdown document with a table and a code block, and its outline in the sidebar.">
</picture>

- New Markdown tab: Ctrl+N. Open file: Ctrl+O. Save: Ctrl+S. Save as: Ctrl+Shift+S. See [Opening and saving files](#opening-and-saving-files).
- The editor renders Markdown as you type. The raw syntax shows only around the cursor.
- Markdown: Toggle source mode (Ctrl+/) switches to plain Markdown text and back.
- Tables, math (KaTeX), Mermaid diagrams and code blocks with highlighting are supported. Markdown: Insert table and table row/column commands are in the command palette.
- Paste or drop an image to copy it into an assets folder next to the document and link it.
- Images from the internet load only after you allow them (Markdown: Allow remote images in this document).
- Focus mode (Markdown: Toggle focus mode) dims everything except the current paragraph. Typewriter mode (Markdown: Toggle typewriter mode) keeps the current line in the middle of the screen.
- The outline in the sidebar lists the document's headings.
- Export to HTML and PDF is built in (Export as HTML, Export as PDF). Export as Word document (DOCX) and Export as EPUB work when pandoc is installed.
- Markdown: Choose theme picks a CSS theme for documents. Markdown: Open themes folder opens the folder where you can add your own.
- Raw HTML inside Markdown is cleaned before it is shown, and diagrams run in a strict mode, so an untrusted document cannot run scripts.

## Code editor

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/code-dark.png">
  <img src="images/user-guide/code-light.png" alt="A TypeScript file open in the code editor, with the project folder in the sidebar.">
</picture>

- Open a new code tab from File > New > Code file, the in-window New (+) menu, or the command palette. Plain text files open in the code editor, and Markdown files over 5 MB (up to 512 MB) fall through to it as well. Images (up to 64 MB) open in the image viewer, PDFs (up to 256 MB) open in the PDF viewer, and binary files or files over 512 MB open in the binary view.
- Multiple cursors, column selection, syntax highlighting, Toggle word wrap (command palette) and Go to line (Ctrl+G on every platform).
- Files keep their line endings (CRLF or LF) and encoding as found.
- When another program changes an open file, the editor asks whether to reload it.

## Viewing images, PDF files and HTML pages

These tabs only show a file. They never change it. Open them like any other file: Open file, the file tree, dropping a file on the window, Open recent, or from your file manager.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/image-viewer-dark.png">
  <img src="images/user-guide/image-viewer-light.png" alt="An image tab showing a landscape picture at actual size, with the fit and zoom buttons above it and its size in pixels in the status bar.">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/pdf-viewer-dark.png">
  <img src="images/user-guide/pdf-viewer-light.png" alt="A PDF tab showing the first page of a report, with the page box, zoom, fit and Find buttons above it.">
</picture>

- Images (PNG, JPEG, GIF, WebP, AVIF, BMP and ICO) open in the image viewer. Fit to window (Ctrl+0) and actual size (Ctrl+1) switch the view, Ctrl or Cmd with + and - zooms (so does Ctrl or Cmd with the mouse wheel), and dragging pans. The status bar shows the file size and the picture's size in pixels. An animated GIF plays.
- PDF files open in the PDF viewer. Pages load as you scroll, so large files open quickly. Go to page, zoom (Ctrl/Cmd with + and -), fit width (Ctrl+0), 100% (Ctrl+1), find in the document (Ctrl+F) and copying text all work from the keyboard. The PDF's bookmarks show in the Outline view in the sidebar. A password-protected file asks for its password, which the app does not keep. A PDF never runs its own scripts, and links to web pages open in your browser.
- Files over 64 MB (images) or 256 MB (PDF files) open in the binary view instead, and the status bar says why (see "Binary view" below). HTML preview is limited to 20 MB.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/html-preview-dark.png">
  <img src="images/user-guide/html-preview-light.png" alt="An HTML file in the code editor on the left and its static preview in a split on the right, with the bar that says scripts are off and remote content is blocked.">
</picture>

- HTML files open in the code editor. Press Preview at the top of the editor, or run Open preview from the command palette, to see the page in a split to the right. The preview reloads within a second whenever you save the file. A new file that is not saved yet has no preview button.
- SVG files open in the code editor too, because they are text. Preview shows them in the image viewer, and the script inside an SVG never runs.
- The HTML preview is static, and the bar at the top of the tab says so. Scripts, forms and pop-ups are off, so a page that needs JavaScript looks incomplete. Links within the page scroll to their target. A link to a web address does not open by itself. The tab shows the address with an Open in browser button, and only that button opens it.
- A file you opened by itself, for example from Downloads, shows its own content only. Its images and style sheets load once its folder is added as a project folder. Files in a project folder load the HTML, CSS, image and font files below the file's own folder, and nothing else.
- Images, styles and fonts from the internet are blocked. Allow remote content in the bar allows them for that file only. The preview never sends a Referer header.
- Open with... lists the kinds of tab that can show a file. For an HTML file it lists the code editor and the preview, and for an SVG file the code editor and the image viewer.
- Image, PDF and HTML preview tabs come back after a restart and can move to another window like other tabs.

## Tree view

The tree view shows an XML or JSON file as a tree you can fold, search and jump from. It never changes the file. The file always opens in the code editor first.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/tree-view-dark.png">
  <img src="images/user-guide/tree-view-light.png" alt="A JSON file in the code editor on the left and its structured tree view in a split on the right.">
</picture>

- Press Tree at the top of the code editor, or run Open tree view from the command palette, to open the tree in a split to the right. The tree reloads within a second whenever you save the file.
- XML files (.xml, .xsd, .xsl, .xslt, .wsdl, .rss, .atom, .plist and .svg) and JSON files (.json, .jsonc, .geojson, .webmanifest, .har) have the Tree button.
- Arrow keys, Page Up and Page Down move through the rows, Right and Left open and close a node, Space toggles expand or collapse, Enter triggers Go to source or Show more, and Home and End jump to the first and last row. Expand all and Collapse all are at the top of the tree. Each container shows how many children it has, and long lists show 500 rows at a time with a Show more row.
- Find (Ctrl+F) looks through names and values. Right-click a tree row or use the toolbar for Copy path, Copy value, Go to source, Expand all, and Collapse all. Copy value (Ctrl+C) copies an XML element or JSON container as serialized XML markup or JSON text (truncated at 1 MB), and copies a leaf or attribute value directly. Go to source opens the file in the code editor at that line and column.
- JSON numbers show exactly as written, so 12345678901234567890 is not rounded. A key that appears twice in the same object is flagged on every occurrence.
- Plain .json files are strict. A comment or a trailing comma is listed as an error. .jsonc files allow both.
- XML is read with no network or file access. External entities, external DTDs and XInclude are not loaded, and declared entities are not expanded. A file that is not well formed shows its first error and the warnings before it in the error list, and each entry has a Go to source button.
- Files over 50 MB, XML files with more than 750,000 nodes and JSON files with more than 2 million nodes are not shown as a tree. The status bar says so, and the file stays in the code editor.
- For JSON files, run Format document from the command palette to fix the indentation. It changes whitespace only. XML files have no formatting command.
- Tree tabs come back after a restart and can move to another window like other tabs.

## Binary view

The binary view shows any file as bytes. It reads the file in small pieces, so a file of several gigabytes opens as fast as a small one. It only shows the file. It has no edit mode and no Save or Save as, and Save all skips it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/binary-view-dark.png">
  <img src="images/user-guide/binary-view-light.png" alt="A binary file open in Hex mode showing offsets, hexadecimal bytes and ASCII characters.">
</picture>

- A file opens in the binary view when no other tab can show it: a file whose first 8 KB hold a NUL byte, a text file over the code editor's 512 MB limit, or an image or PDF file over its viewer's limit. The status bar says why. A code or Markdown tab that finds such a file, for example after a restart, shows an Open in binary view button.
- To open any file in it, use Open with... and pick Binary.
- Hex mode shows each row's offset, 16 bytes in hex and the same bytes as characters. A byte that does not print shows as a dot. Text mode shows the bytes as text in the encoding you pick: UTF-8, UTF-16 LE or BE, or a single-byte encoding such as Windows-1252. Control characters show as symbols. A file that looks binary opens in Hex mode, and a large text file in Text mode.
- Go to offset takes a whole number, such as 4096, or a hex number, such as 0x1000. Ctrl+G (Cmd+G on macOS) moves to the box.
- Click a byte and Shift-click another to select the bytes between them, or drag across them. From the keyboard, the arrow keys, Page Up, Page Down, Home and End move the cursor, Shift with any of them selects, and Ctrl+Home and Ctrl+End go to the start and end of the file.
- Copy as hex and Copy as text copy the selection, up to 1 MB. Ctrl+C (Cmd+C) copies it the way the current mode shows it.
- Find searches the whole file for hex bytes, such as 4A 6F 62, or for text in the chosen encoding (patterns up to 1 KB). Ctrl+F (Cmd+F) moves to the box, and Enter or Find next searches from the cursor to the end of the file. A long search shows how far it has read. Cancel search, or Escape while a search is running, stops it. Closing the tab stops it too.
- When the file changes on disk, a bar offers Reload. Until you reload, the view shows the bytes that are there now, and a file that got shorter simply ends sooner.
- Binary tabs come back after a restart at the same offset, mode and encoding, and can move to another window like other tabs.

## Terminals

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/terminal-dark.png">
  <img src="images/user-guide/terminal-light.png" alt="A terminal tab listing a project folder and printing the start of its README.">
</picture>

- New terminal: Ctrl+Shift+` (Ctrl on every platform). New terminal with shell... lets you pick a shell. The app finds zsh, bash, PowerShell and, on Windows, WSL distributions.
- Split the terminal with Split terminal right (Ctrl+Shift+5, Ctrl on every platform) or Split terminal down. Both open a new terminal in the active terminal's folder.
- Right-click for Copy, Paste, Select all and Clear. Programs that use the mouse keep right-click, so use Shift+right-click for the menu there.
- Pasting more than one line asks first, so a pasted command does not run by accident.
- Programs running in the terminal cannot write to your clipboard.
- Font, font size, default shell, GPU rendering and saving scrollback for restore are configured in `settings.json` (no Settings tab controls yet).
- Closing a terminal with a running program asks first.
- Duplicate (right-click the tab, or Duplicate tab in the command palette) opens a new terminal with the same shell, including one you picked with New terminal with shell... or a WSL distribution. It starts in the folder the original is in now. The app takes that folder from the last folder report the shell sent (OSC 7), then on macOS and Linux from the shell process itself, and otherwise uses the folder the original tab started in.
- Windows PowerShell and cmd do not send folder reports by default, so on Windows a duplicate of those shells starts in the folder the original tab started in, not the one you changed to.
- A duplicate is a new shell. It does not carry over running programs, shell variables, aliases, history, scrollback or activated environments (such as a Python virtual environment).

## SSH

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/ssh-host-key-dark.png">
  <img src="images/user-guide/ssh-host-key-light.png" alt="The unknown host prompt showing the server's key type and fingerprint, with imported OpenSSH sessions in the sidebar.">
</picture>

- SSH: Quick connect (Ctrl+Alt+K) connects to `user@host:port`.
- SSH: Show sessions (Ctrl+Alt+S) opens the saved sessions tree. SSH: New session creates one.
- SSH: Import sessions from OpenSSH config reads `~/.ssh/config`, including `Include` and `Match`.
- Import from other apps (in the sessions sidebar and on the SSH session page) imports SSH sessions from FileZilla, PuTTY, MobaXterm and Tabby. On the SSH session page, Fill from a saved session copies the settings of any saved or imported session. Saved passwords are not copied.
- Sign-in methods: password, key file with passphrase, keyboard-interactive (for one-time codes) and the SSH agent. Jump hosts and ProxyCommand are supported.
- Key files: OpenSSH keys, PEM keys (such as the `.pem` files cloud consoles hand out, in RSA, EC or PKCS#8 form, encrypted or not) and PuTTY version 2 RSA keys. A key file set on a session, or picked in the transfer tab's Quick connect, is tried before the SSH agent and before your default keys in `~/.ssh`. PuTTYgen saves version 3 keys by default, and those can't be read: open the key in PuTTYgen, choose Conversions > Export OpenSSH key, and use that file. If a key can't be used, the reason is shown above the password prompt.
- The first time you connect to a host, the app shows its key fingerprint and asks you to accept it. Accepted keys go to `known_hosts`.
- If a host's key has changed, the app refuses the connection and sends nothing to the server. The warning shows both keys and the line in `known_hosts` to remove if you trust the new key. For keys stored in Boafodesk's own `known_hosts`, you can also use Forget host key (button or command palette).
- Port forwards: local, remote and dynamic (SOCKS) forwards are listed in the session's Active forwards panel, where you can add, stop and remove them.
- Passwords and passphrases you choose to save are stored encrypted (see [Passwords and the vault](#passwords-and-the-vault)).
- Duplicate (right-click the tab, or Duplicate tab in the command palette) opens a new connection to the same saved session or quick-connect address, with the same user, key, jump hosts and saved passwords. Host key checks and any password or one-time code prompts happen as for any new connection. The two tabs are independent: closing or losing one leaves the other connected.
- If the original shell reported its folder (see Enable folder tracking under [SFTP sidebar](#sftp-sidebar)), the duplicate types `cd` with that folder once its shell is ready. The folder is quoted for POSIX shells such as bash, zsh and sh. A folder that contains control characters, a backslash, `!` or curly quotes is not sent, and the duplicate stays in the login folder. The `cd` is sent only once, so if the copy reconnects later, its new shell starts in the login folder.
- A duplicate does not copy port forwards, because the original already holds their local ports. Add forwards to the copy from its Active forwards panel if you need them. Running programs, shell variables, aliases, history and scrollback are not carried over either.

### SFTP sidebar

An SSH tab can show its remote files in the sidebar (SFTP files).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/sftp-sidebar-dark.png">
  <img src="images/user-guide/sftp-sidebar-light.png" alt="A connected SSH tab with its remote files listed in the SFTP files sidebar.">
</picture>

- Follow terminal folder keeps the file list in the folder your remote shell is in. The remote shell must report its folder. Enable folder tracking gives you a one-line snippet that turns this on. Sync to terminal folder jumps there once.
- Upload by dropping files on the list. Download, rename, delete and create folders from the right-click menu.

## File transfer

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/transfer-dark.png">
  <img src="images/user-guide/transfer-light.png" alt="A transfer tab with the local project folder on the left, the FTPS server's files on the right, and an empty transfer queue below.">
</picture>

- Transfer: New transfer tab (Ctrl+Alt+T) opens a tab with a local pane and a remote pane. Drag files between them.
- Protocols: SFTP through your saved SSH sessions or Quick connect, FTP, and FTPS (explicit and implicit). Plain FTP sends passwords unencrypted, and the app warns you.
- For SFTP, Quick connect has an optional Key file field. Type a path or choose Browse to sign in with a private key, such as a `.pem` file. See the key formats under [SSH](#ssh).
- FTPS servers must present a valid certificate. If the certificate cannot be checked, the app shows it and asks.
- Transfers wait in a queue that you can pause and resume. Partial files resume where they stopped. Failed transfers retry. Retry interval and per-server concurrency are configured in `settings.json` (no Settings tab controls yet).
- Open a remote file in an editor tab. Saving uploads it back, and the app warns you if the remote file changed since you opened it.
- Import sessions from another app... (command palette, or Import from other apps on the transfer tab's start screen) imports saved sessions from FileZilla, PuTTY, MobaXterm and Tabby files. FTP sites and SSH sessions appear in the start screen's lists right away. Imported passwords go to the vault.

## VNC viewer

The VNC viewer shows and controls the desktop of another computer that runs a VNC server.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/vnc-viewer-dark.png">
  <img src="images/user-guide/vnc-viewer-light.png" alt="A VNC tab connected to a saved connection, showing the remote desktop scaled to fit, with the control and clipboard buttons above it.">
</picture>

- VNC: New connection opens a VNC tab. Pick a saved connection, or type a host and port (the default port is 5900) and press Connect. The IP scanner's Open in VNC viewer button opens a tab for a host that has a port from 5900 to 5910 open.
- Route: Direct connects over the network. Through SSH sends the connection through one of your saved SSH sessions. The host and port are then the ones the SSH server sees, often `127.0.0.1`. SSH host key and password questions appear in the tab, and closing the tab ends the SSH connection too.
- A direct connection is not encrypted and the app cannot check who answers. Anyone on the network between you and the server can read the screen and what you type. The app warns you and asks you to confirm every time you connect directly. Use a route through SSH when you can.
- Saved connections keep the host, port and route. A password is optional. Leave the password field empty when you save to keep the one that is saved, or press Remove saved password to delete it. Saved passwords go to the vault (see [Passwords and the vault](#passwords-and-the-vault)). If the server asks for a password that is not saved, the tab asks for it, and for a saved connection you can choose to save it.
- Sign-in works with servers that need no password and servers that use a VNC password. A server that offers only other sign-in methods is reported as unsupported.
- A session starts view only. Control the remote desktop lets your keyboard and mouse reach the server. Send Ctrl+Alt+Del works only while you control it. Scale to fit shrinks or grows the picture to the tab.
- The clipboard is off in both directions. Send my clipboard sends the text you copied here to the server when you return to the tab, and only while Control the remote desktop is also turned on. Receive its clipboard copies text the server sends to your clipboard. Turn each on only for a server you trust.
- You can move a VNC tab to another window without signing in again and without dropping its SSH connection. A server that asks its user to accept each viewer asks again.
- After you restart the app, a VNC tab shows a Reconnect button. It never reconnects by itself.

## Speed dashboard

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/speed-dashboard-dark.png">
  <img src="images/user-guide/speed-dashboard-light.png" alt="The speed dashboard with the last test result, the live traffic graph and the history controls.">
</picture>

- The speed dashboard opens as the first tab at startup. If other tabs are already open, such as a file you opened the app with, it opens behind them. Turn that off in the Speed tab's own Settings section, or open it later with File > New > Speed dashboard, the New (+) menu, or Speed: Open speed dashboard.
- The live graph shows your network throughput each second.
- Run test measures download, upload, latency and jitter with the provider you choose: Cloudflare (the default), M-Lab, or your own LibreSpeed server.
- Cloudflare and M-Lab keep the results of each test, and M-Lab publishes them with your IP address. The app tells you this before the first test with each provider. A LibreSpeed server you run yourself keeps nothing elsewhere.
- Scheduled tests run every 60 minutes while the app is open. They are skipped on battery and on metered networks, and both rules can be changed in the Speed tab's own Settings section.
- History is kept for a year. Views cover 24 hours, 7 days, 30 days and 1 year, filtered by network, with CSV export.
- Record public IP, on the result card, keeps the public address the provider saw with each result, including scheduled tests. It is off by default. The address stays on your computer, shows on the card and goes into CSV exports. With Cloudflare it adds one small request to the same server. Some M-Lab servers do not report the address, and then the result has none.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/speed-history-dark.png">
  <img src="images/user-guide/speed-history-light.png" alt="Thirty days of download, upload and latency history.">
</picture>

## IP scanner

The scanner finds devices on your network and the services they offer. It needs no administrator rights, and results stay on your computer unless you export them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/scanner-dark.png">
  <img src="images/user-guide/scanner-light.png" alt="A saved scan of five hosts, with their addresses, names, MAC addresses and vendors.">
</picture>

### Running a scan

1. Open a scanner tab from File > New > IP Scanner, the in-window New (+) menu, or Network: Open IP Scanner in the command palette.
2. Pick one of your local subnets, or type a target: `192.168.1.0/24`, `10.0.0.5-10.0.0.40`, `10.0.0.5-40` or single addresses, separated by commas or spaces. Only IPv4 is supported.
3. Choose which ports to check: none, the common list (SSH, web, file sharing, remote desktop, printers and similar), your own list such as `22, 80, 8000-8100`, or every port.
4. Choose whether to look up names.

The scanner finds hosts with ping and TCP connections. A host that ignores ping can still show up when it answers on a common port. For each host it shows the response time, MAC address and vendor (on your own subnet), names from reverse DNS, mDNS and NetBIOS, and open ports.

You can cancel a scan at any time. Closing the tab that started a scan also cancels it.

### Saved scans and Wake-on-LAN

- Save a scan to keep its results. Compare the current scan against a saved scan, or compare two saved scans, to see which devices appeared, went away or changed.
- Export results as a CSV file.
- Wake-on-LAN sends a wake-up packet to a device on your local subnet, using its MAC address.

### Guardrails

The scanner is meant for networks you are allowed to scan.

- Your local subnets are the default target. Private ranges such as a VPN are allowed.
- Before scanning public addresses, the app asks for confirmation in a system dialog.
- Every-port scans are limited to 16 addresses, and the app asks first.
- One scan covers at most 65,536 addresses, and only one scan runs at a time.
- Probe concurrency (default 64, at most 256) and start rate (default 200 per second, at most 1,000) are configured in `settings.json` (no Settings tab controls yet). You can lower these limits, not remove them.

### Device vendor names

Vendor names come from the IEEE list of network hardware makers. The list is not included with the app. The first time the scanner can use it, the app asks whether to download it from the IEEE website. If you agree, the list is downloaded once and kept with your app data. Without it, scans work the same and the vendor column stays empty.

### macOS Local Network permission

On macOS 15 and later, the system asks whether Boafodesk may find and connect to devices on your local network. Choose Allow. The same permission covers SSH and file transfer to computers on your local network.

If you chose Don't Allow, the scanner says local network access was refused. To change it:

1. Open System Settings, then Privacy & Security, then Local Network.
2. Turn on Boafodesk.
3. Run the scan again.

macOS may ask again after an update, while releases are not yet signed.

## Network tools

Network tools is a tab with six pages: Ping, Traceroute, DNS lookup, Port check, TLS certificate and Subnet calculator. Open it from File > New > Network tools, the in-window New (+) menu, or Network: Open Network Tools in the command palette. Each use opens a new tab, so you can keep several open. In the scanner, select a host and choose Network tools to open the tab with that host's address filled in on the five network pages (Subnet calculator stays blank).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/network-tools-dark.png">
  <img src="images/user-guide/network-tools-light.png" alt="The Network tools tab on the Subnet calculator page showing the network, usable range, mask, wildcard and broadcast address for 192.0.2.10/24.">
</picture>

Use the arrow keys, Home and End to move between the pages. The five network pages run independently and each has a button labeled for its task (Ping, Trace route, Look up, Check ports, Get certificate) that switches to Stop while running. Subnet calculator runs locally and has only Calculate. Pressing Enter in a field starts the run. Copy results copies the page's results as plain text. The tab remembers what you typed in each page across app restarts and window moves (not the results, and closing the tab resets it).

Public hosts need no confirmation, since checking a public host is what these tools are for. Every answer from the network is shown as plain text.

### Ping

Enter a host name or IP address and choose IPv4, IPv6 or automatic. Send a set number of echoes (1 to 1,000) or keep going until you press Stop. At most one echo is sent each second. The page shows the address it used, a chart of the last 60 round-trip times with lost echoes marked, and the number sent and received, the loss as a percent, and the minimum, average and maximum times. If your computer has no ping command, the page says so.

### Traceroute

Lists the routers between this computer and the target, up to 30 hops, with the times of each probe. A star means a probe got no answer. Names are looked up after each address appears. Only one traceroute runs at a time. On Linux the page needs the traceroute command. If it is missing, the page tells you to install the "traceroute" package with your package manager. macOS and Windows include it. The Flatpak build hides this page when the sandbox cannot run the command.

### DNS lookup

Looks up one name and one record type: A, AAAA, CNAME, MX, NS, TXT, SOA, SRV, CAA or PTR. Enter an IP address to find its name. Each question goes to one server. By default that is the first server your system uses. You can enter another server as an IP address. The result shows which server answered, the time taken, a status such as "The name does not exist", and the records. A query times out after 5 seconds.

### Port check

Checks whether TCP ports accept a connection. Enter ports like `22, 80, 443, 8000-8010`, up to 100 at a time. The results are sorted by port and show open, closed or no answer, with the connect time, or the error code when the connection failed.

### TLS certificate

Connects to a port (443 by default), reads the certificate and closes the connection. Nothing is sent after the handshake. The page shows whether the certificate is trusted, whether the name matches, how many days are left before it expires, the protocol and cipher, and the whole chain with each certificate's subject, issuer, alternative names, dates, serial number and SHA-256 fingerprint. For an IP address you can enter a server name to send and check against. A host name is used as it is.

The trusted answer is Boafodesk's own check against your operating system's certificate list and the roots built into the app. A web browser can give a different answer.

### Subnet calculator

Enter an address with a prefix (`192.168.1.10/24`), an IPv4 address with a mask (`192.168.1.10 255.255.255.0`) or an IPv6 address with a prefix (`2001:db8::1/64`). The page shows the network, the first and last usable address, the number of usable addresses, and for IPv4 the mask, wildcard mask and broadcast address. A /31 and a /32 are handled as single links and single hosts. IPv6 has no broadcast address, so its range runs from the network address to the last address. If the address has host bits set, the page shows the network and says so.

To split the subnet, enter a longer prefix. The page shows how many subnets that makes and lists the first 256. This page needs no network access.

## API client

The API client sends web requests and reads API descriptions (OpenAPI and Swagger). Open it from File > New, the New (+) menu, or the command palette: API: New request, API: New spec, API: Open API spec from file, API: Open API spec from URL, or API: Open API collection.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/api-client-dark.png">
  <img src="images/user-guide/api-client-light.png" alt="A GET request tab with its URL, a bearer token marked Saved in vault, and the 200 OK status line of the JSON response.">
</picture>

### Requests

A request tab has a method, a URL, query parameters, headers, a body (none, JSON, form fields or raw text) and sign-in details (none, basic, bearer token or API key). Write a path parameter as `{petId}` in the URL and fill in its value below. Write a variable as `{{host}}`. Variables come from the environment you pick for a collection.

Send runs the request. You can cancel while it runs. The response shows the status, time, size, headers, any redirects and the final address. The body appears in a read-only code view. JSON is indented only when it is small enough. HTML is never displayed as a page, only as text.

Copy as curl shows the command for the request. Passwords and tokens appear as placeholders, never as real values.

### Passwords and tokens

Type a password, token or API key into its secret field once. It goes straight to the vault, and the tab keeps only a name. The field then says "Saved in vault", with Replace and Delete. Nothing you type there is written to your saved tabs, your collections or the screen again.

A secret is tied to the site it was saved for. It is sent only to that site. The first send to a new site asks you to allow it. Reference one in a request as `{{secret:name}}`.

Tabs you save and collections you write to disk are checked for values that look like tokens. If one is found, you see where, and you can choose Save anyway. Responses are never saved with your tabs.

### Collections and environments

A collection is a folder of saved requests. Save a request to a collection to keep it. An environment is a set of variables, such as a host name for development and another for production. Plain variables are stored in the collection's files. Secret variables are stored in the vault, and the files hold only their names.

### Certificates

If a site's certificate is not trusted, the request stops and shows who issued it. You can choose "Trust this certificate" for that site, and the request is sent again. Trust covers that site and that certificate, on every port. A different certificate asks again.

### Redirects

A redirect to a different site is not followed on its own. The tab names the new site and offers "Resend to" that site.

### Large responses

Large and binary responses are not shown. The tab shows the size and a Save as button. The temporary copy is removed when you send again or close the tab.

### API descriptions

An API spec tab opens a file or a URL, then lists the operations grouped by tag, with their parameters, bodies, responses and examples. Descriptions are shown as plain text. If the spec points to other web addresses, the tab lists them and asks before it loads them.

Try it opens a request tab filled in from an operation and the server you choose. It never sends anything on its own. The first send of a request that came from a spec asks you to confirm the full address. A spec loaded from the web that points at your own computer or network gets a warning. Any double braces in spec text get a backslash in front of them so a spec cannot read your variables or secrets. The request still sends them as plain double braces, and the request tab tells you when that happened.

### Not in this version

- No scripts, tests or pre-request code.
- No GraphQL, WebSocket or gRPC.
- No client certificates and no OAuth sign-in flows.
- No importing from other API tools.
- Spec tabs do not reload on their own after a restart. Press Reload.

## Connect to and links between tools

Connect to (in File, the Activity Bar, and the command palette) opens a connection from an address you type. These forms work:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/connect-to-dark.png">
  <img src="images/user-guide/connect-to-light.png" alt="The Connect to address box showing matched tool options and saved session details for lab-desktop.example.com.">
</picture>

- `ssh://user@host:port` or `user@host` opens an SSH tab.
- `sftp://user@host/folder`, `ftp://host` and `ftps://host` open a transfer tab. `ftps://` uses explicit TLS, except on port 990, which uses implicit TLS.
- `vnc://host:5901` opens the VNC viewer.
- `http://host/path` and `https://host/path` open a request in the API client.
- A bare host name or IP address shows one item for each kind, and you pick one.

Before you pick an item, the list shows the kind, the address and the saved session it will use. If exactly one saved session matches the host, port and user name, the tab connects with that session. Otherwise the tab is filled in and waits until you choose Connect, and nothing is sent to the server before that. When a VNC address has no saved VNC session and exactly one saved SSH session points at the same host, the VNC tab is filled in to connect through that SSH session.

Addresses are checked strictly. An address with spaces, control or hidden characters, a backslash, a percent-encoded host name, a user name that starts with `-`, a bad port or more than 2,048 characters is refused. International host names are converted to their ASCII form. A password in an address (`user:password@host`) is removed, and you're asked for it when you connect. For web addresses, the part after `?` or `#` is removed, since it often holds keys. A request opened from an address starts with no environment, collection or sign-in.

Connect to keeps the last 15 addresses you opened with it, without passwords or queries. Clear recent addresses is at the end of the list when the box is empty. Settings > Connect to > Remember recent addresses turns the list off and clears it.

Other places that open addresses:

- The IP scanner's host menu offers Open SSH and Open SFTP when port 22 (or a port that answers as SSH) is open or ports were not scanned, Open FTP and Open FTPS for port 21, Open in VNC viewer for ports 5900 to 5910, Open in API client and Open in browser for ports 80, 443, 8080 and 8443, Network tools, and Wake on LAN. Copy address copies the IP address. Every address is built from the IP address, never from a name a device reports about itself.
- In an SSH tab's Active forwards panel, a running local forward has Open in API client and Open in browser, and a dynamic forward has Copy SOCKS address. The address comes from the forward's own local port. Browse files on the SSH tab's toolbar shows the same connection's files in the SFTP files sidebar.

Links in Markdown files, HTML previews, terminal output and API responses never open a connection tab, and neither does an address passed to the app when it starts. Boafodesk does not register itself with the operating system for `ssh://` or other connection links.

## Themes

Settings (Ctrl+,) has a theme picker with previews. Six themes ship: Classic Dark (the default), Classic Light, Kente Night, Dusk Glass, Frost Glass and Emerald Glass.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/settings-themes-dark.png">
  <img src="images/user-guide/settings-themes-light.png" alt="The theme picker in Settings, with a preview of each of the six themes.">
</picture>

- Glass themes use the system's translucent window material on macOS and on Windows 11.
- Settings has two transparency sliders. Background transparency lets the desktop show through the title bar, activity bar, sidebars and tab strip (Use theme default resets it). Content transparency does the same for editors, terminals and pages inside tabs. Text stays solid with both. By default, content transparency is half of the background setting. Choose Use default to go back to that.
- A terminal opened while content transparency is off stays solid until you open it again.
- On Linux, on older Windows versions, or when the system's reduce transparency or high contrast setting is on, glass themes show a solid background. Settings tells you why.
- Themes and transparency switch without a restart or reopening a window.

## Passwords and the vault

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/user-guide/vault-dark.png">
  <img src="images/user-guide/vault-light.png" alt="The Create a master-password vault dialog, which explains that passwords saved so far move into the vault, with both password fields filled in.">
</picture>

- Saved passwords and passphrases are encrypted with a key held by your operating system: the Keychain on macOS, DPAPI on Windows, or the secret service on Linux. They are never written in plain text.
- On Linux without a secret service, the app requires a master-password vault instead.
- Vault: Create master-password vault encrypts saved secrets with a password you choose. It cannot be recovered if you forget it. Vault: Unlock, Vault: Lock and Vault: Change master password manage it.
- Vault: Export secrets and Vault: Import secrets move your saved secrets between computers as an encrypted file.

## Updates

The app checks GitHub Releases for new versions a short time after it starts and every 6 hours. To stop these background checks, clear "Check for updates automatically" under Settings, Updates.

To check now, choose Check for Updates in the app menu (macOS) or the Help menu (Windows and Linux), or run "Check for updates" from the command palette. This works whether or not background checks are on, and the notice shows "Boafodesk is up to date." or the error when there is nothing to install.

- Windows and AppImage: the update downloads in the background and installs when you quit or click restart. Each download is checked against the hash published with the release.
- macOS: a notice links to the release page. Download the new version and replace the app. Once releases are signed, macOS updates install in the background as on Windows.
- .deb and .rpm: a notice tells you a new version exists. Install it with your package manager.
- Flatpak: the app does not check. Update with `flatpak update`.

## Flatpak

The Flatpak is built in CI as a test artifact. It is not on Flathub yet.

- Local terminals are not available. A terminal tab, including one restored from an earlier session, shows "Local terminals are not available in the Flatpak build of Boafodesk. Open an SSH tab to work in a shell."
- The sandbox gives the app network access, your SSH agent, the secret service for saved passwords, the display and graphics, and your home folder for files, `~/.ssh` and projects.
- Install a test bundle with `flatpak install --user --bundle <file>.flatpak`. It needs the Flathub remote for its runtime.

## Privacy

Boafodesk sends no usage data. The app connects to the internet only for what you ask: servers you connect to (SSH, transfer, VNC), API requests and remote specs you open, Network tools queries, speed tests with the provider you choose, the IEEE list when you agree to download it, remote Markdown images or HTML preview content you allow, and update checks on GitHub Releases, which you can turn off. Speed test results keep your public IP address only if you turn on Record public IP.
