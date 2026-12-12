# Boafodesk development plan

Status: final draft for owner approval. Date: 2026-12-07, revised 2026-12-08. Builds on [decision record 0001](decisions/0001-product-decisions.md). The 2026-12-08 revision adds milestones M4.5, M4.6 and M6 ([decision record 0014](decisions/0014-rename-polish-and-remote-assistance.md)). M4.5 renamed the app from its working name to Boafodesk ([decision record 0015](decisions/0015-m4.5-rename.md)). The 2026-12-12 revision adds M5.6 (VNC viewer), M5.7 (API client) and screenshots in the user guide ([decision record 0024](decisions/0024-vnc-viewer-api-client-screenshots.md)).

## 1. What we are building

Boafodesk is one open-source (Apache-2.0) desktop app for macOS, Windows 11 and Linux that combines:

- a Markdown editor that renders as you type and shows the raw syntax only where the cursor is,
- a code and plain-text editor with multiple cursors, a command palette and project-wide search,
- local terminals and SSH sessions,
- SFTP, FTP and FTPS file transfer, as a sidebar on SSH tabs and as a dual-pane transfer tab,
- an internet speed dashboard that doubles as the home page,
- an IP scanner,
- a VNC viewer for remote desktops that run a standard VNC server,
- an OpenAPI reader and API client for testing HTTP APIs,
- a choice of themes, including translucent glass themes.

Everything opens as a tab. All tabs come back after a restart.

The name means "helper's desk": "boafo" is Akan for helper. The app took this name in M4.5. After 1.0, M6 adds remote assistance: one copy of the app can view and, with permission, control another copy on the same local network, with no server in between.

## 2. Original work

Boafodesk is written from scratch. Every line of code is either ours or comes from an open-source library used under its license.

- No code, assets, styles or text are copied from any other application, and no application is decompiled or inspected internally.
- Dependencies must be under permissive licenses (MIT, BSD, ISC, Apache-2.0, MPL-2.0 used as a library). A CI license check fails the build on GPL or AGPL dependencies.
- Third-party code copied into the repo keeps its copyright header and is listed in `NOTICE`.
- Import formats for existing connection files (OpenSSH config, FileZilla, PuTTY, MobaXterm, Tabby) are documented from sample files we create ourselves. The other apps are named only to say which files we can import.
- Every commit carries a DCO sign-off (`git commit -s`), stating the author has the right to contribute it.

## 3. Open items

| Item | Needed by | Owner action |
|------|-----------|--------------|
| GitHub organization and empty repo | Before the first push | Done. The repo is `Rhomicom-Systems-Inc/boafodesk` |
| Apple Developer Program, organization account | Start of M5 | Enroll Rhomicom Systems Inc. ($99 a year). Apple needs a D-U-N-S number for the company, and enrollment can take weeks, so apply about a month before M5 |
| Windows code signing | Start of M5 | Rhomicom Systems Inc. is a US company, so Microsoft's Artifact Signing should be open to it (about $10 a month [Likely]; Microsoft checks the company's identity first). Fallback: an OV certificate in a cloud HSM, roughly $200 to $500 a year [Likely] |
| Signing secrets in GitHub Actions | M5 | Add them as repository secrets. Agents never see or handle them |
| Name check for "Boafodesk" | Before M4.5 | Taken as confirmed when the owner renamed the GitHub repo on 2026-12-08 (record 0015, owner should review). Search the USPTO and Ghana registers, including names close to it in remote-support software, and confirm the npm scope, GitHub repo name and domain are free. If the name fails, M4.6 runs first and the rename waits for a new name |
| Logo artwork | Before M4.5 | Decided 2026-12-08: the Weave Tile logo (record 0014, item 10). Vector artwork approved 2026-12-08 and stored in `docs/brand/`: `boafodesk-logo.svg` (full), `boafodesk-logo-small.svg` (32 px and below) and `boafodesk-logo-mono.svg` (one color). M4.5 builds every icon from these files |
| Rename the GitHub repo | During M4.5 | Done 2026-12-08, ahead of M4.5: the repo is now `Rhomicom-Systems-Inc/boafodesk` and the local working folder is `boafodesk`. GitHub redirects the old URL while no new repo takes the old name [Likely]. M4.5 points the updater feed, `homepage` and release URLs at the new repo |
| IEEE OUI list redistribution terms | M5 | Confirm. Until then the app downloads the list on first use |

## 4. Architecture

### Process model

| Process | Runs | Why separate |
|---------|------|--------------|
| Main | Windows, menus, IPC routing, settings, session store, secrets (safeStorage is main-only [Likely]), updater, the hidden speed-test window | Owns everything that needs Electron's privileged APIs |
| Renderer (per window) | React UI, Milkdown, CodeMirror, xterm.js, charts | Sandboxed, no Node access |
| pty-host (utility process) | node-pty local shells | Native module, can hang on Windows ConPTY |
| remote-host (utility process) | ssh2 sessions, port forwards, SFTP, FTP/FTPS pool, transfer queue, VNC connection bridge (M5.6) | Long-lived sockets, crypto load |
| api-host (utility process, M5.7) | API client requests and spec fetches through Electron `net` with its own in-memory session | Untrusted responses stay out of main and the renderer; cookies and secrets never reach a page |
| api-spec-host (utility process, M5.7) | Parsing one spec, started per job and killed after 20 seconds | Hostile YAML or JSON can only hang or crash a process with no network and no files ([record 0026](decisions/0026-m5.7-contracts.md)) |
| net-host (utility process) | Throughput sampler, scheduler | Bursty network work |
| scan-host (utility process) | IP scanner probes (ping, TCP, names, neighbor table), started per scan and stopped when idle | Many short probes and OS commands; a crash ends only the scan ([record 0018](decisions/0018-m5-contracts.md)) |

Storage (better-sqlite3) starts in main and moves to its own utility process if profiling shows main blocking. If a utility process crashes, main restarts it and the affected tabs show a reconnect state. If a renderer crashes, main reloads the window from the last saved state.

Live state that must survive moving a tab between windows (pty sessions, SSH connections, unsaved buffers) lives in main or a utility process, not in the renderer.

### Windows and tabs

Tabs and splits use dockview. Each window is an independent BrowserWindow with its own dockview layout. Moving a tab to another window serializes its view state, hands it to main, and recreates it in the target window, reattaching to the live session by id. dockview's built-in popouts are not used: they are child windows of one layout and need a same-origin URL that `file:` pages cannot provide [Verified by review]. M0 includes a spike that proves this design.

Every tab kind (markdown, code, terminal, ssh, sftp-browser, transfer, dashboard, scanner, settings, and from M5.6 and M5.7 vnc, api-spec and api-request) implements one interface from `packages/contracts`: create, render, serialize, restore, dispose. Each package registers its kinds, commands, settings and translation namespace through its own `register()` entry, so no two agents edit a shared registry file. This interface is the future plugin seam (decision 34).

From M4.6:

- The tab strip wraps onto extra rows when tabs do not fit, so every tab stays visible. Wrapping is a setting with a row limit. Each row change resizes the panels below it, so terminals get one resize per change, not one per frame. If dockview cannot wrap cleanly, the fallback is a single row with a list of all tabs at its end.
- The tab menu adds Close others, Close to the left, Close to the right and Close all. Left and right count within the tab's group. One confirmation lists everything that would be lost: unsaved files, terminals with a running process, SSH sessions and active transfers.
- Merge all windows (Window menu and command palette) moves every tab from the other windows into the focused window and closes the emptied windows. Live sessions reattach by id, as when moving one tab. Split layouts in the other windows are not kept.
- Every pane has a right-click menu. The tab-kind interface gains an optional context menu hook. Text fields and both editors get cut, copy, paste, select all and spelling suggestions. The terminal gets copy, paste (through the multi-line paste warning), select all and clear. Programs that use the mouse in the terminal keep right-click, and Shift+right-click opens the menu there. Shift+F10 and the menu key open the same menus from the keyboard.

### Repository layout

```
apps/desktop/           Electron main, preload, renderer shell
packages/contracts/     IPC types, zod schemas, tab-kind interface
packages/workspace/     tab model, layout, session store, hot exit
packages/editor-md/     Milkdown setup, plugins, export
packages/editor-code/   CodeMirror 6, editor commands
packages/search/        go to anything, find in files
packages/terminal/      xterm.js UI, pty-host
packages/ssh/           ssh2 sessions, config and known_hosts parsing, forwarding
packages/transfer/      SFTP and FTP clients, connection pool, queue, remote editing
packages/vault/         safeStorage adapter, master-password vault, importers
packages/speed/         providers, scheduler, throughput sampler
packages/netscan/       scanner, OUI data, Wake-on-LAN
packages/vnc/           VNC viewer tab and connection bridge (M5.6)
packages/apiclient/     OpenAPI reader, request tabs, environments, api-host (M5.7)
packages/remote/        remote assistance: pairing, screen sharing, input (M6)
packages/storage/       SQLite schema and migrations
packages/ui/            shared components, theme tokens and themes, i18n
docs/                   decisions, plan, user and contributor guides
```

### Security

- Renderer: `contextIsolation`, `sandbox` on, `nodeIntegration` off, strict CSP, one typed preload API. Main checks the sender frame on every IPC message and validates payloads with zod.
- Navigation: `setWindowOpenHandler` denies all, `will-navigate` is blocked, `shell.openExternal` allows only http, https and mailto.
- Electron fuses: RunAsNode off, Node options and inspect flags off, asar integrity on.
- Markdown content is untrusted. Raw HTML in Markdown is sanitized with DOMPurify. Mermaid runs with `securityLevel: 'strict'`. KaTeX `trust` stays off. Remote images load only after the user allows them per file or folder.
- Custom CSS themes and exported HTML cannot load remote resources.
- Terminal: OSC 52 clipboard writes off by default, warning before pasting multiple lines.
- SSH: unknown host keys need explicit approval, changed keys are blocked with a clear warning. Plain FTP shows a warning.
- Updates before M5: builds are unsigned (section 5, "Unsigned until M5"). Windows and AppImage updates install in place and are checked against the SHA-512 hash in the release metadata, fetched over HTTPS. That proves the file is the one on GitHub Releases, not who built it. macOS cannot install updates in place without a signed app [Likely], so the app shows a notice with a download link instead.
- Updates from M5: signed on macOS and Windows and verified by the updater. Flatpak, .deb and .rpm update through their package managers.

### Credentials

- `safeStorage` encrypts data with a key held by the OS (Keychain on macOS, DPAPI on Windows, the secret service on Linux). The app stores the encrypted blobs itself in its user-data folder. Main decrypts on demand and passes a secret to remote-host per connection, never to a renderer.
- On Linux, if `safeStorage.getSelectedStorageBackend()` returns `basic_text` there is no real key store [Verified by review]. The app then requires the master-password vault instead of storing secrets weakly.
- Optional vault: master password, key derived with scrypt from Node's crypto module, AES-256-GCM. Encrypted export and import.

### Session restore and hot exit

- Workspace state is a versioned JSON file in user data, written atomically (temp file, then rename), debounced to 1 second and on quit. Each schema version has a tested migration.
- Unsaved buffers go to `backups/` on every pause in typing and are restored first on launch.
- Local terminal scrollback is saved on quit, capped at 10,000 lines per tab, encrypted with safeStorage because it can hold secrets, and can be turned off.
- Remote tabs restore as placeholders with Reconnect (decision 27).
- No password, passphrase or token is written in plain text anywhere. A CI test enforces this (section 7).

### Speed test

- Providers behind one interface: Cloudflare (default), M-Lab NDT7, LibreSpeed (user's own server).
- Cloudflare's library measures with the browser's resource-timing API [Verified by review], so tests run in a hidden window owned by main with background throttling off. Utility processes cannot open windows [Likely].
- Cloudflare and M-Lab both keep test results, and M-Lab publishes them with IP addresses. The app says this before the first test with each provider and lets the user pick another. This keeps decision 32 (no telemetry) honest.
- Live throughput comes from OS network counters each second. `systeminformation` can be slow on Windows [Likely], so M4 starts by measuring it against direct OS calls.
- Scheduler: every 60 minutes while the app is open, skipped on battery (Electron `powerMonitor`) or metered networks. Metered detection: Windows network cost API, NetworkManager on Linux, and on macOS `NWPath.isExpensive` through a small native addon [Likely]. Users can also mark a network as metered.
- Charts: uPlot.

### IP scanner

- Discovery: OS `ping` per address with a concurrency limit, judged by exit code because Windows localizes its output [Likely], with `LC_ALL=C` on macOS and Linux. TCP connects on common ports find hosts that ignore ping.
- MAC addresses from the OS ARP or neighbor table. Vendor names from the IEEE OUI list (see open items). Wireshark's `manuf` file is GPL and is not used.
- Names: reverse DNS, mDNS on port 5353 with address reuse, NetBIOS node status queries from an ephemeral port.
- Ports: TCP connect scans, common ports by default, custom lists and full range on request.
- Wake-on-LAN, saved scans with a diff view.
- macOS 15 and later asks for Local Network permission for LAN access, which also affects SSH to LAN hosts [Likely]. The app ships the usage text and explains what to do if the user denied it.
- Guardrails: local subnets by default, confirmation before public ranges, rate limits the user can lower but not remove.

### Themes

- `packages/ui` owns one set of design tokens as CSS variables. Every package's styles use them, and the CodeMirror, Milkdown, xterm.js and dockview themes are built from them, so one switch restyles the whole window.
- Six themes ship, all chosen by the owner from the sample designs: Classic Dark (the default), Classic Light, Kente Night, Dusk Glass, Frost Glass and Emerald Glass. Kente Night adds a woven band under the title bar and a woven-pattern background.
- Glass themes use the OS's own window materials: vibrancy on macOS, Mica or Acrylic through `backgroundMaterial` on Windows 11 22H2 and later [Likely]. Only the title bar, tab strip, sidebars and menus are translucent. Editor and terminal surfaces stay opaque, for readability and because a transparent WebGL terminal is slower [Likely].
- Linux and older Windows builds get a solid version of each glass theme, since there is no reliable blur there [Likely]. The OS settings for reduced transparency and high contrast also switch glass off.
- Themes switch without a restart, except where window transparency has to be set when a window is created. Then the app offers to reopen the window [Likely].
- Background images and patterns are local files shipped with the app or chosen by the user. Like custom CSS, themes cannot load remote resources. The M1 custom CSS themes for Markdown keep working on top of the tokens.

### VNC viewer (M5.6)

A tab that shows and controls a remote desktop running a standard VNC server, such as a Linux desktop, a single-board computer or a virtual machine. It is a client only: it captures nothing and injects nothing on the local machine, so it needs no OS permissions and no signing. App-to-app sharing stays in M6.

- Client: noVNC core (MPL-2.0, used as a library) [Likely] in the renderer. remote-host opens the TCP connection and passes bytes to the tab over a MessagePort shaped like a WebSocket. The bridge opens only the host and port the tab asked for, so it cannot be used as a general TCP proxy.
- Encryption: the VNC protocol has no server identity check and weak password sign-in. Connections go through a tunnel on a saved SSH session by default. The tunnel opens no local listening port ([record 0025](decisions/0025-m5.6-contracts.md)). A direct connection shows a warning every time, as plain FTP does.
- Sign-in: VNC password, stored in the vault and never sent automatically to a host whose address changed. remote-host signs in to the server itself, so the password never reaches a renderer. Apple's Screen Sharing sign-in and the protocol's own TLS options are not in the first version [Likely unsupported over our bridge].
- Sessions start view-only, with a toggle for control. Clipboard sharing is off in both directions by default. Scale to fit and Send Ctrl+Alt+Del are in the tab's toolbar.
- The scanner offers Open in VNC viewer for hosts with ports 5900 to 5910 open.
- On restore the tab comes back as a placeholder with Reconnect, like SSH.
- Not covered: RDP, which has no mature client under a permissive license.

### API client (M5.7)

An OpenAPI reader and a tool for building, sending and saving HTTP requests.

- Spec reader (`api-spec` tab): OpenAPI 3.0 and 3.1 and Swagger 2.0, in JSON or YAML, from a file or a URL the user types. Parsed and validated with @apidevtools/swagger-parser (MIT) in api-spec-host, a separate process per spec with a 20 second limit, a 10 MB cap and a YAML alias budget. Validation problems show as warnings and never stop a spec from rendering. Our own viewer, built on the theme tokens, lists operations by tag with their parameters, schemas and examples. Try it opens a request tab filled in from the operation and shows the full target URL before anything is sent.
- Specs are untrusted. `$ref` links to local files are not followed. Links to remote URLs are followed only after the user allows that origin, as with remote Markdown images, and are capped at 50 documents and 25 MB.
- Request tab (`api-request`): method, URL, path and query parameters, headers, JSON, form and raw bodies, and sign-in by basic, bearer token or API key. Environments hold `{{variables}}`. Copy as curl masks secrets.
- Responses: status, headers, size and total time, with the body in a read-only CodeMirror view (JSON formatted). HTML is never rendered. Bodies over 2 MB are saved to a temporary file with a random name, readable only by the user, offered through Save as and deleted when the tab closes. A running request can be cancelled.
- Transport: Electron's `net` module in api-host, chosen in the M5.7 spike ([record 0026](decisions/0026-m5.7-contracts.md)). It uses the OS certificate store and the system proxy. It refuses the Host, Content-Length, Keep-Alive, Transfer-Encoding, Proxy-Authorization and Referer headers, so the request tab rejects them. Certificates are checked, with a per-host opt-out tied to the certificate's fingerprint and confirmed in a dialog that warns. Our code follows redirects: when the origin changes it drops Authorization, Cookie and every header that holds a secret, and a cross-origin 307 or 308 asks first.
- Storage: collections are plain files in a project folder, one file per request, so they can live in git. Secrets are stored in the vault and referenced by name, never written to collection files. The renderer sends a secret to main once and keeps only its name. Each secret is bound to the origins it was sent to: the first send to a new origin asks in a dialog from main, because a collection from git is untrusted. A check warns when a collection file holds what looks like a token. Request history stays in memory, because responses carry tokens and cookies.
- Not in the first version: pre-request and test scripts (`node:vm` is not a sandbox), multipart and file bodies, OAuth 2 flows, client certificates, a timing breakdown, restoring the last response, and importing other apps' collections.

### Remote assistance (M6, after 1.0)

One copy of the app shares its screen with another copy on the same local network. There is no rendezvous or relay server: the two machines connect directly, so both must reach each other on a private network, a VPN included.

- Off by default. The person being helped (the host) starts a session. The app then listens on one port on its private addresses only, shows that address and a one-time code, and announces itself over mDNS so the helper can pick it from a list or type the address.
- Pairing: the two apps prove they know the same code with a password-authenticated key exchange (PAKE, a method that checks a shared code without sending it), so a wrong code or a machine in the middle fails. Three wrong attempts end the session. Each session gets a new code.
- Screen: Electron's `desktopCapturer`, sent over WebRTC. WebRTC's setup messages go over the paired connection, with local candidates only and no STUN or TURN. The WebRTC certificate fingerprints are checked over the paired connection.
- Control: sessions start view-only. The helper asks for control and the host approves it. Input is injected by a small native module per OS: `SendInput` on Windows, `CGEvent` on macOS (needs the Accessibility permission), XTest on X11. On Wayland the screen-cast portal provides the picture and the RemoteDesktop portal provides control where the desktop offers it. Otherwise the session stays view-only [Likely].
- The host always sees who is connected, with a Stop button and a global shortcut that ends the session. Clipboard sharing is off by default. There is no unattended access and no file transfer in the first version. Each session is logged locally.
- Public IP addresses are refused. Only private ranges (RFC 1918, link-local, IPv6 unique local) are allowed.
- Not covered: the Windows sign-in screen and administrator prompts, which need a system service, and the macOS login window.
- macOS grants Screen Recording and Accessibility to a signed app identity, so this feature comes after signing in M5.

## 5. Milestones

M0 ships nothing to users. Every later milestone ends with a tagged release that installs and runs on all targets in section 6, with its acceptance checks passing in CI.

### Unsigned until M5

Releases v0.1 to v0.6 ship unsigned, to keep costs at zero until the product is ready for wider use. What that means for users:

- macOS: the first launch is blocked. The user opens System Settings, Privacy and Security, and chooses Open Anyway [Likely]. Updates come as a notice with a download link.
- Windows: SmartScreen shows "Windows protected your PC". The user chooses More info, then Run anyway. Auto-update works.
- Linux: no difference.

These releases are aimed at testers and early users who accept the warnings. Signing arrives in M5.

### M0: Foundation

- Monorepo with a pnpm catalog for dependency versions, lint, format, typecheck, Vitest, Playwright, CI on every target.
- Electron skeleton with the security settings in section 4, typed IPC, i18n, per-package `register()`.
- Storage package with schema and migration framework.
- Installers for every target, with node-pty and better-sqlite3 loading on each.
- macOS builds ad-hoc signed (no Apple account needed), which Apple Silicon requires before an app will run at all [Likely].
- `LICENSE`, `NOTICE`, `README.md`, `SECURITY.md`, `CONTRIBUTING.md` with DCO, CI license check, axe accessibility checks in Playwright.
- Spikes, each with a pass mark:
  - Milkdown: a corpus of 200 Markdown files round-trips with zero unintended changes, p95 keystroke latency under 50 ms in a 1,000-line file with tables, math and diagrams, and IME composition (Japanese, Chinese) works. If it fails, the fallback is our own ProseMirror schema on Milkdown's lower layers, or a CodeMirror 6 live-preview mode that hides syntax outside the cursor's block.
  - Multi-window: move a terminal and an unsaved editor tab between windows without losing state.
  - Updater: on Windows and Linux AppImage an unsigned build updates itself to the next one; on macOS the app detects the new release and opens its download page.

Exit: all spikes pass or have an agreed fallback, and installers load native modules on all eight target combinations.

### M1: Editor workbench (v0.1)

- Tabs, split groups, multiple windows, session restore, hot exit, crash recovery.
- Markdown: inline live preview, source mode, outline and file tree, tables, KaTeX, Mermaid, code blocks, image paste and drop into an assets folder, HTML and PDF export, pandoc DOCX and EPUB export when pandoc is installed, word count, focus and typewriter modes, custom CSS themes.
- Code: CodeMirror 6 with multiple cursors, column selection, syntax highlighting, command palette, go to anything, find and replace across files with regex, distraction-free mode, project folders.
- File basics: watch open files and prompt on external changes, detect encoding and BOM, keep CRLF or LF as found.
- Files over 5 MB open in the code editor even when they are Markdown.
- Unsigned macOS release with an update notice.

Acceptance: a 50 MB log file shows first content in under 3 seconds; restart with unsaved edits in three tabs across two windows restores all of them byte for byte; an external edit to an open file triggers the prompt; the spike corpus still round-trips cleanly.

### M2: Terminals, SSH and keychain (v0.2)

- xterm.js with WebGL rendering, node-pty local shells (zsh, bash, PowerShell, WSL distros found automatically), split terminals.
- SSH: password, key, keyboard-interactive (for 2FA prompts), agent (ssh-agent, Pageant, Windows OpenSSH agent pipe), jump hosts, ProxyCommand (we spawn the command and hand its stream to ssh2), local, remote and dynamic forwarding, keep-alive.
- Our own parsers for `~/.ssh/config` (including `Include` and `Match`) and `known_hosts` (hashed hosts, `[host]:port`, `@cert-authority`, `@revoked`). ssh2 has neither and accepts any host key unless told otherwise [Verified by review].
- Quick-connect bar, saved session tree, OpenSSH config import.
- SFTP sidebar that follows the terminal's folder when the remote shell reports it (OSC 7), with a one-click snippet to enable that and a manual sync button.
- Vault package: safeStorage storage for passwords and passphrases, master-password vault.
- Windows x64 and ARM64 releases with auto-update (unsigned).
- Restore: local terminals in their last folder with scrollback, remote tabs as placeholders.

Acceptance: connect through a jump host with keyboard-interactive auth, reject a changed host key, forward a port and fetch through it, upload a file in the sidebar. Scan the user-data folder for every test password and find none.

### M3: File transfer (v0.3)

- Dual-pane transfer tab: local and remote panes, drag between them, queue with pause, resume of partial transfers, retry.
- basic-ftp runs one transfer per connection [Verified by review], so the queue uses a connection pool with a per-server limit (default 2, user-adjustable).
- Protocols: SFTP (through ssh2), FTP, FTPS explicit and implicit, certificate checks.
- Remote file editing: open in a tab, save uploads back, warn when the remote file changed since it was opened.
- Importers for FileZilla, PuTTY, MobaXterm and Tabby session files. Imported passwords go to the vault.

Acceptance: queue 500 files of mixed sizes per protocol, cut the network mid-transfer, resume, and compare SHA-256 hashes computed on the server.

### M4: Speed dashboard (v0.4)

- Live throughput graph, full tests on the three providers with privacy notices, scheduler with battery and metered rules.
- History in SQLite for one year, 24-hour, 7-day, 30-day and 1-year views, filters by network, CSV export.
- Dashboard as the first tab, restored tabs behind it, can be turned off.

Acceptance: a LibreSpeed container returns results that reach history and the chart; one year of synthetic history (about 9,000 tests) renders each view in under 500 ms.

### M4.5: Rename to Boafodesk (v0.5)

The owner confirms the name first (section 3). The logo is the Weave Tile: a diagonal woven pattern in gold, green, red and black fills the app tile, with a white monitor showing a terminal prompt in the middle. No release has reached users yet, so there is no data migration and no upgrade path from builds under the working name.

- One agent, no parallel streams, because the change touches every package. No other milestone branch is open while it runs.
- Product name, app ID, executable and installer names, package scope (`@boafodesk/*`), the preload global and its type, user-data folder and database file name, updater feed and release URLs (to `Rhomicom-Systems-Inc/boafodesk`), README, NOTICE, docs and contributor guides.
- New icons from the Weave Tile source artwork in `docs/brand/` for every target: macOS .icns, Windows .ico, Linux PNG sizes, the in-app logo and the favicon of exported HTML. The weave is busy at small sizes, so 32 px and below use a simplified version with wider stripes and a larger monitor.
- Internal CSS class prefixes (`kd-`) and the `kd-speed` URL scheme stay, because end-to-end selectors depend on them and users never see them.
- A CI check fails the build if the old name appears outside decision records.

Acceptance: the CI name check passes; installers build and launch on all eight target combinations; all unit, end-to-end and earlier acceptance checks pass; on a machine with a test build under the working name installed, Boafodesk starts clean and leaves the old build's data alone.

### M4.6: Workbench polish and themes (v0.6)

Three streams: tabs and windows (`packages/workspace`), context menus (contract hook plus each tab kind), themes (`packages/ui` and every package's styles). Details in section 4, "Windows and tabs" and "Themes".

- Tabs: multi-row tab strip, starting with a one-day spike against its pass mark, with the single-row tab list as fallback. Close others, to the left, to the right and all, with one combined confirmation. Merge all windows.
- Right-click menus in every pane, plus keyboard access.
- Theme tokens, all six themes, native glass materials with solid fallbacks, a theme picker in Settings with previews.

Acceptance: with 60 tabs in one group every tab is visible or listed; while rows change a running terminal loses no output and its pty gets one resize per change; Close to the right over two unsaved files and a live SSH session shows one confirmation listing all three; Merge all windows across three windows, including a terminal and an unsaved editor, ends in one window with no lost state, and a restart restores it; right-click copy and paste work in the Markdown editor, the code editor, a text field and the terminal on every OS; axe finds no contrast failures in any theme (glass themes are checked in their solid form, since axe cannot see native materials); themes switch without a restart; cold start regresses less than 15%.

### M5: IP scanner, signing and 1.0

- Scanner with every feature in section 4.
- Code signing and Apple notarization for macOS, code signing for Windows x64 and ARM64, with the secrets held in GitHub Actions.
- In-place auto-update on macOS, now that builds are signed.
- A signed 0.9 release candidate first, so the update to 1.0 is tested signed to signed.
- Linux packages: AppImage, .deb, .rpm, and a Flatpak without local terminals for Flathub.
- User guide, contributor guide, release checklist.

Acceptance: scan a Docker network in CI and find every container with correct open ports and names; install 0.9 on each OS, update to 1.0, and confirm settings and tabs survive.

### M5.6: VNC viewer (v0.8)

Runs while M5's signing work waits on the owner's accounts ([record 0024](decisions/0024-vnc-viewer-api-client-screenshots.md)). Design in section 4, "VNC viewer". Opens with a one-day spike: noVNC connects through a MessagePort bridge from remote-host, builds with electron-vite and passes the license check.

- `packages/vnc`: the viewer tab, the bridge in remote-host, SSH tunnelling through `packages/ssh`, vault storage for passwords.
- Scanner link, command palette entries, user guide section.

Acceptance: connect to a VNC server in Docker directly and through an SSH forward; a wrong password is refused; a direct connection shows the warning; view-only blocks input, checked on the server side; the bridge refuses a host or port no tab requested; the tab moves between windows without a password prompt and without dropping the SSH connection (the VNC stream itself is opened again, [record 0025](decisions/0025-m5.6-contracts.md)); the password is not on disk in plain text.

### M5.7: API client (v0.8.x)

Design in section 4, "API client". The spike picked Electron `net` over undici, measured on certificate store, proxy and cancel support ([record 0026](decisions/0026-m5.7-contracts.md)). Version 0.9 stays reserved for M5's signed release candidate.

- `packages/apiclient`: api-host, api-spec-host, the spec reader tab, the request tab, environments and collections.
- Vault references for secrets, command palette entries, user guide section.

Acceptance: Swagger 2.0, OpenAPI 3.0 and 3.1 fixtures render; a spec with `$ref` links to `file:///etc/passwd` and to remote URLs resolves nothing without consent; a cross-origin redirect drops the Authorization header; an invalid certificate fails by default; a secret never appears in collection files, history, logs or session state; a 50 MB response does not freeze the window; cancel stops a slow request.

### M6: Remote assistance on the local network (v1.1)

Design in section 4, "Remote assistance". The milestone opens with a spike and a decision record, each with a pass mark:

- A PAKE library under a permissive license, or our own implementation of a published PAKE on Node's crypto module, reviewed like the vault.
- Input injection on each OS: our own small native module or a permissively licensed one that passes the license check. The spike also decides whether that module ships inside the app or as an optional download, since remote-control code can trip antivirus tools.
- 1080p at 30 frames a second with under 100 ms from input to updated picture on a wired local network [Guess as a pass mark].
- What works on Wayland and in the Flatpak build.

Then: the remote package, a host panel (start, code, address, Stop), a helper tab that shows the remote screen as a tab like any other, the control request and approval flow, the local session log.

Acceptance: on the macOS and Windows CI runners two packaged copies connect over a private address, pair with the code, stream frames, and deliver input to a test injector; a wrong code is refused and three wrong codes end the session; a public address is refused; Stop ends the session and closes the port within one second. The release checklist adds a manual run between two physical machines on each OS.

## 6. Targets

| OS | Formats | Architectures |
|----|---------|---------------|
| macOS 12+ | .dmg, universal | x64 and arm64 in one app |
| Windows 11 | NSIS installer | x64, arm64 |
| Linux | AppImage, .deb, .rpm, Flatpak | x64; arm64 built in CI, published once stable |

Native modules are built natively on each runner architecture. The macOS universal app merges the x64 and arm64 builds. node-pty on Windows needs Spectre-mitigated build libraries and requires Windows 10 1809 or later [Verified by review], which a Windows 11 target meets.

## 7. Testing

- Vitest per package: config and known_hosts parsers, ping and ARP output per OS, import formats, vault, scheduler, state migrations.
- Playwright driving the packaged app on every OS, with axe accessibility checks and keyboard-only flows.
- CI runners, all free for public repos [Verified by review]: macOS arm64, `macos-15-intel`, Windows x64, `windows-11-arm`, Ubuntu x64, `ubuntu-24.04-arm`.
- Linux runners use Docker: OpenSSH with a jump host, vsftpd with TLS, pure-ftpd, LibreSpeed, and a container network for the scanner. macOS and Windows runners cannot run these containers [Likely], so they use in-process test servers (ssh2's own server class and a Node FTP server).
- From M5.6 and M5.7: a VNC server container on Linux runners and an in-process VNC protocol stub on macOS and Windows; a mock HTTP and HTTPS server with a self-signed certificate, redirects and slow responses.
- Secrets test after every scripted session.
- Performance: fail a build if cold start or keystroke latency regresses more than 15% against a rolling baseline. Absolute timings on shared runners are too noisy to gate on.

### User guide screenshots

A docs task that can run before M5.6 ([record 0024](decisions/0024-vnc-viewer-api-client-screenshots.md)). It extends the existing `pnpm visual:capture` script.

- `pnpm docs:screenshots` drives the built app with Playwright through one scene per user guide section: tabs and splits, command palette, Markdown, code, terminal, SSH host key prompt, SFTP sidebar, transfer, speed dashboard, scanner, settings and themes, vault. Dialogs and panels are captured as element crops.
- Every scene is captured in Classic Light and Classic Dark, at 1280 by 800. The guide shows the version that matches the reader's light or dark setting where the viewer supports it (an HTML `picture` element with a `prefers-color-scheme` source), with Classic Light as the fallback.
- Fixed sample data: a fresh user-data folder, a fixture project, the end-to-end SSH and FTP test servers, seeded speed history, a saved scan with documentation addresses (192.0.2.0/24) and example.com names, a terminal prompt set through the environment, and fake vault entries.
- Before each capture the script scans the page text for the machine's username, hostname, home folder and IP addresses, and fails if any appear.
- Captured on macOS, so fonts render the same on every run. Glass themes appear in their solid form.
- Images go to `docs/images/user-guide/`, with alt text in the guide. A unit test checks that every image the guide names exists and every image in the folder is used.
- Taken by hand once per OS, because a page capture cannot see them: native right-click menus, window buttons, glass materials, and OS dialogs such as the macOS first-launch block, SmartScreen and the Local Network prompt. These go into the user guide and [Installing unsigned releases](install-unsigned.md).
- The release checklist gains a step: regenerate the screenshots when the UI changed, and review the image diff.

## 8. How we work

Boafodesk is built by the project owner and Claude (Anthropic's AI model, working through Claude Code). The owner sets direction and merges. Claude plans, writes, tests and reviews the code, and runs other AI agents for parallel work.

### Roles

| Who | Does | Does not |
|-----|------|----------|
| Owner | Sets scope, approves plans, reviews and merges PRs into `main`, holds accounts, certificates and secrets, publishes releases | |
| Lead agent (Claude) | Runs each milestone end to end: contracts, task split, subagents, integration, review, PRs, decision log | Merge into `main`, handle signing secrets, buy anything, delete what it did not create |
| Module agents | Build one package each in their own worktree, with tests | Add dependencies, edit other packages, push |
| Consultant model | Answers questions the lead would otherwise ask the owner | Write code |

### Working without blocking

- The owner reviews at the end of each milestone, not during it. The lead does not stop to ask questions mid-milestone.
- A question the lead cannot settle from this plan, the decision record or the code goes to the consultant model with the relevant context. The lead follows its answer and records it.
- Every decision made on the owner's behalf goes into `docs/decisions/` as a short record: the question, the options, the choice, who chose (lead or consultant), and whether the owner should look at it again. Each milestone's final report lists these.
- Some things still wait for the owner whatever happens: destructive commands (deleting data, branches or worktrees the lead did not create, force pushes), anything touching `main`, purchases and account sign-ups, secrets, and publishing a release.

### Model choice per task

| Work | Model |
|------|-------|
| Lead, contracts, security-sensitive code (IPC, vault, SSH host keys, updater, remote assistance pairing and input), final reviews | The most capable model available |
| Consultant for open questions | The most capable model available that is not running the lead |
| Well-specified features (importers, CSV export, charts, scanner parsers) | A mid-tier model such as Sonnet |
| Mechanical work (translation keys, doc formatting, fixture files) | A small model such as Haiku |

### Branches and pull requests

- `main` holds only reviewed work. Only the owner merges into it.
- Each milestone gets a `milestone/mN` branch. Its first commit holds that milestone's contracts and every new dependency, added through the pnpm catalog. Module agents never run `pnpm add`.
- Module agents work in worktrees under `.claude/worktrees/` on `feature/`, `fix/`, `chore/` or `docs/` branches cut from `milestone/mN`. If a contract has to change, the lead changes it on `milestone/mN` and module branches rebase.
- A throwaway `integration/mN` branch merges all module branches for end-to-end tests. It is never pushed.
- The lead pushes module and milestone branches and opens PRs: one per module into `milestone/mN`, then `milestone/mN` into `main` for the release. The lead never pushes `main` and never force-pushes.
- PRs are opened through the owner's authenticated `gh` CLI, so GitHub lists the owner as the PR author. Commits written by Claude carry the trailer `Co-authored-by: Claude <noreply@anthropic.com>`, which credits Claude as a co-author on GitHub once merged [Likely].

### Done means verified

Before the lead hands over a milestone:

- lint, typecheck, unit and end-to-end tests pass locally and in CI on every target,
- the lead has read every diff from every module agent,
- the acceptance checks for the milestone have run and their output is in the PR,
- a final report lists what changed, decisions made on the owner's behalf, anything not verified, and what the owner should check before release.

### Pace

One milestone per working session. Running all of them in one session would leave the owner a review of the whole product at once. The lead stops at the end of each milestone with its PRs open.

## 9. Risks

| Risk | Effect | Mitigation |
|------|--------|------------|
| Copied or GPL code slips in | License claims against a public repo | Section 2 rules, CI license check, DCO, lead review of every diff |
| Milkdown fails the spike | Editor feels unfinished | Pass marks set in M0, ProseMirror or CodeMirror fallback |
| Native module breaks on one target | Blocked release | Built and loaded on every target from M0 |
| Unsigned builds until M5 | macOS blocks the first launch until the user approves it in System Settings; Windows SmartScreen warns; macOS has no in-place updates | Install guide with screenshots per OS, SHA-256 checksums on every release, update notice with download link on macOS |
| Keychain prompts on macOS before signing | Ad-hoc signatures change with every build, so macOS may ask again for Keychain access after each update [Likely] | Explain the prompt in the install guide; the problem goes away with signing in M5 |
| Signing accounts take time | M5 delayed | Apply for the Apple account and Windows signing about a month before M5 starts |
| Remote shell does not report its folder | SFTP sidebar out of sync | OSC 7 snippet and manual sync button |
| macOS Local Network permission denied | Scanner and LAN SSH fail silently | Usage text, denied-state screen |
| Decisions made without the owner pile up | Surprises at review | Decision records per choice, listed in every milestone report |
| Scope: many tools in one app | Slow progress, bloat | Usable release per milestone, module seams, lazy-loaded tab kinds |
| Electron memory with many tabs | Complaints on low-end machines | Measured per release, lazy loading |
| Multi-row tab strip resizes panels | Terminals redraw and reflow as rows change | Row limit, one pty resize per change, single-row tab list as fallback |
| Glass themes hurt readability or speed | Hard-to-read text, slower rendering | Glass on chrome only, opaque editor and terminal, solid fallback, OS reduced-transparency setting respected |
| Old name left behind after the rename | Mixed branding, broken paths | One-agent rename, CI name check |
| Remote assistance misused, for example by someone on a phone call talking a user into sharing | Someone takes control of a machine | Off by default, private networks only, new code per session, view-only until the host approves control, always-visible Stop, no unattended access |
| VNC connections without encryption | Passwords and screen contents readable on the network | SSH tunnel by default, a warning on every direct connection, view-only start, clipboard off |
| API client stores tokens or follows a hostile spec | Secrets on disk in plain text; a spec reads local files or reaches internal URLs | Secrets only in the vault, history in memory, `$ref` to files never followed and remote ones only after consent, secrets test covers collection files |
| Screenshots show personal data | The capturing machine's username, hostname or addresses published in the docs | Fixed sample data and a page-text check that fails the capture |
| Remote-control code flagged by antivirus | Warnings that taint the signed app | Comes after signing; the M6 spike decides whether input injection ships as an optional download |
