# Boafodesk development plan

Status: final draft for owner approval. Date: 2026-12-07, revised 2026-12-08. Builds on [decision record 0001](decisions/0001-product-decisions.md). The 2026-12-08 revision adds milestones M4.5, M4.6 and M6 ([decision record 0014](decisions/0014-rename-polish-and-remote-assistance.md)). M4.5 renamed the app from its working name to Boafodesk ([decision record 0015](decisions/0015-m4.5-rename.md)). The 2026-12-12 revision adds M5.6 (VNC viewer), M5.7 (API client) and screenshots in the user guide ([decision record 0024](decisions/0024-vnc-viewer-api-client-screenshots.md)). The 2026-12-13 revision adds M5.8, an opt-in AI assistant ([decision record 0028](decisions/0028-ai-assistant.md)). A second 2026-12-13 revision adds a File menu and opening files from the OS in 0.8.5, and M5.9, image, PDF and HTML viewers, both ahead of M5.8 ([decision record 0029](decisions/0029-file-menu-and-viewers.md)). The 2026-12-15 revision adds M5.10 (links between tools), M5.11 (network tools), M5.12 (RDP viewer), M5.13 (Telnet and serial console), M5.14 (typing into several tabs and snippets) and M5.15 (a portable Windows build) ([decision record 0032](decisions/0032-workbench-links-and-it-tools.md)). A second 2026-12-15 revision adds M5.16, a tree view for XML and JSON and a binary view for any file, ahead of M5.8 ([decision record 0033](decisions/0033-tree-and-binary-views.md)). A third 2026-12-15 revision runs M5.15, M5.14 and M5.12 after M5.16 and before M5.8, with M5.13 after M5.8 ([decision record 0037](decisions/0037-milestone-order-after-m5.16.md)). A 2026-12-19 revision removes the horizontal top launcher toolbar and moves those actions into `File > New`, the Activity Bar bottom utility rail and a `+` button in each tab group header ([decision record 0039](decisions/0039-move-new-toolbar-to-file-menu.md)). A 2026-12-20 revision adds preview tabs for files opened from the file tree ([decision record 0040](decisions/0040-preview-tabs.md)).

## 1. What we are building

Boafodesk is one open-source (Apache-2.0) desktop app for macOS, Windows 11 and Linux that combines:

- a Markdown editor that renders as you type and shows the raw syntax only where the cursor is,
- a code and plain-text editor with multiple cursors, a command palette and project-wide search,
- local terminals and SSH sessions,
- SFTP, FTP and FTPS file transfer, as a sidebar on SSH tabs and as a dual-pane transfer tab,
- an internet speed dashboard that doubles as the home page,
- an IP scanner and network tools: ping, traceroute, DNS lookup, port check, TLS certificate details and a subnet calculator,
- a VNC viewer for remote desktops that run a standard VNC server, and an RDP viewer for Windows desktops if its spike passes,
- Telnet and serial console tabs for network devices and boards,
- an OpenAPI reader and API client for testing HTTP APIs,
- viewers for images, PDF files and HTML pages, a tree view for XML and JSON, and a binary view that shows any file as bytes, however large,
- an optional AI assistant in the editors, terminals and API client, off until the user turns it on and chooses a provider: a cloud service with the user's own key, or a model running on the user's own machine or network,
- a choice of themes, including translucent glass themes.

Everything opens as a tab. All tabs come back after a restart. The tools link to each other: a host found by the scanner opens in SSH, SFTP, VNC, RDP or the API client, a port forward opens in the API client, and one Connect to box takes an address and opens the right tab.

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
| Windows test machine for RDP | M5.12 spike | Provided 2026-12-15: a Windows virtual machine on the owner's network, with its password kept outside the repo ([record 0037](decisions/0037-milestone-order-after-m5.16.md)). It needs Remote Desktop with Network Level Authentication on, and OpenSSH Server for the M5.15 check. CI uses a test RDP server with Network Level Authentication, chosen in the spike, and an xrdp container for TLS without it |
| USB serial adapter | M5.13 release checks | Any USB serial adapter or a board with a serial console, for the manual check on each OS. CI uses a virtual serial pair on Linux and a mock elsewhere |
| AI provider keys for testing | M5.8 spike and release checks | Run the cloud latency measurement and the manual check of each first-class cloud provider (OpenAI, Anthropic, Google Gemini) with the owner's own keys, or provide keys through a local environment variable. Agents never store them. CI uses recorded fixtures and needs no key |

## 4. Architecture

### Process model

| Process | Runs | Why separate |
|---------|------|--------------|
| Main | Windows, menus, IPC routing, settings, session store, secrets (safeStorage is main-only [Likely]), updater, the hidden speed-test window | Owns everything that needs Electron's privileged APIs |
| Renderer (per window) | React UI, Milkdown, CodeMirror, xterm.js, charts | Sandboxed, no Node access |
| pty-host (utility process) | node-pty local shells | Native module, can hang on Windows ConPTY |
| remote-host (utility process) | ssh2 sessions, port forwards, SFTP, FTP/FTPS pool, transfer queue, VNC connection bridge (M5.6), SSH tunnel streams for RDP (M5.12), Telnet connections (M5.13) | Long-lived sockets, crypto load |
| api-host (utility process, M5.7) | API client requests and spec fetches through Electron `net` with its own in-memory session | Untrusted responses stay out of main and the renderer; cookies and secrets never reach a page |
| api-spec-host (utility process, M5.7) | Parsing one spec, started per job and killed after 20 seconds | Hostile YAML or JSON can only hang or crash a process with no network and no files ([record 0026](decisions/0026-m5.7-contracts.md)) |
| ai-host (utility process, M5.8) | AI provider requests through Electron `net` with its own in-memory session, started per request and stopped when idle | Not running while AI is off, so "no AI traffic" can be checked. Keys arrive per request from main and the vault stays in main ([record 0028](decisions/0028-ai-assistant.md)) |
| rdp-host (utility process, M5.12) | RDP protocol, sign-in and screen decoding, started when an RDP tab opens and stopped when the last one closes | New parser and codecs fed by an untrusted server. A crash ends only RDP tabs. The password arrives per connection from main |
| serial-host (utility process, M5.13) | Serial ports through `serialport`, started when a serial tab opens and stopped when the last one closes | Native module that can hang when a device is unplugged |
| net-host (utility process) | Throughput sampler, scheduler | Bursty network work |
| scan-host (utility process) | IP scanner probes (ping, TCP, names, neighbor table) and the network tools (M5.11), started per scan or tool run and stopped when idle. The tools run in a second instance of their own | Many short probes and OS commands; a crash ends only the scan, or only the tool runs in flight ([record 0018](decisions/0018-m5-contracts.md), [record 0035](decisions/0035-m5.11-network-tools.md)) |

Storage (better-sqlite3) starts in main and moves to its own utility process if profiling shows main blocking. If a utility process crashes, main restarts it and the affected tabs show a reconnect state. If a renderer crashes, main reloads the window from the last saved state.

Live state that must survive moving a tab between windows (pty sessions, SSH connections, unsaved buffers) lives in main or a utility process, not in the renderer.

### Windows and tabs

Tabs and splits use dockview. Each window is an independent BrowserWindow with its own dockview layout. Moving a tab to another window serializes its view state, hands it to main, and recreates it in the target window, reattaching to the live session by id. dockview's built-in popouts are not used: they are child windows of one layout and need a same-origin URL that `file:` pages cannot provide [Verified by review]. M0 includes a spike that proves this design.

Every tab kind (markdown, code, terminal, ssh, ssh-profile, transfer, dashboard, scanner, net-tools, settings, vnc, api-spec, api-request, image, pdf, html-preview, tree and binary) implements one interface from `packages/contracts`: create, render, serialize, restore, dispose. Each package registers its kinds, commands, settings and translation namespace through its own `register()` entry, so no two agents edit a shared registry file. This interface is the future plugin seam (decision 34).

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
packages/files/         file reading and writing, file tree, recent files, reveal/copy path, binary detection
packages/search/        go to anything, find in files
packages/terminal/      xterm.js UI, pty-host, Telnet (M5.13), groups and snippets (M5.14)
packages/ssh/           ssh2 sessions, config and known_hosts parsing, forwarding
packages/transfer/      SFTP and FTP clients, connection pool, queue, remote editing
packages/vault/         safeStorage adapter, master-password vault, importers
packages/speed/         providers, scheduler, throughput sampler
packages/netscan/       scanner, OUI data, Wake-on-LAN, network tools tab (M5.11)
packages/vnc/           VNC viewer tab and connection bridge (M5.6)
packages/apiclient/     OpenAPI reader, request tabs, environments, api-host (M5.7)
packages/viewers/       image, PDF and HTML preview tabs, the preview scheme (M5.9), tree and binary views (M5.16)
packages/ai/            AI assistant: ai-host, provider adapters, redaction, consent (M5.8)
packages/rdp/           RDP viewer tab and rdp-host (M5.12)
packages/serial/        serial console tab and serial-host (M5.13)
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
- HTML files and PDF files are untrusted. From M5.9 the HTML preview shows pages with scripts off in a sandboxed frame, and PDF files never run their scripts (section 4, "File viewers"). From M5.16 XML and JSON are parsed in a renderer worker, never in main (the binary search reads bytes in main without parsing them), with no external entities loaded and no entities expanded, and the binary view reads granted regular files in ranges of at most 1 MB.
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
- From M5.10 each host's menu opens the tools that fit its open ports (section 4, "Links between tools"). From M5.11 it also opens the network tools on that host.

### Links between tools (M5.10)

The tools share one way to open a connection, so a result in one tool leads to the next step in another ([record 0032](decisions/0032-workbench-links-and-it-tools.md)).

- Each connection tab kind registers the address forms it opens: `ssh://`, `sftp://`, `ftp://`, `ftps://`, `vnc://`, `http://` and `https://` (the API client), and later `rdp://` (M5.12) and `telnet://` (M5.13). `ftps://` means explicit TLS on port 21 unless the port is 990, which means implicit TLS. A `vnc://` address follows the VNC viewer's default of a tunnel through a saved SSH session, and the number after the colon is always a port. A missing port means the kind's default.
- A contract in `packages/contracts` carries the parsed address: kind, host, port, user and path. Our own parser, tested against a table of hostile inputs, refuses control characters, spaces, backslashes, a percent-encoded host, a user that starts with `-`, a port outside 1 to 65535, and anything over 2,048 characters. International host names are shown in their ASCII (punycode) form.
- Main validates the contract with zod and does the saved-session match itself. A renderer cannot name a saved session for an address. A link fills in a new tab and shows the target before anything is sent. It connects without a further click only when a saved session matches the host, port and user exactly, or, with no user given, when exactly one saved session exists for that host and port. The rule from the VNC viewer holds for every kind: a saved password is never sent to a host whose address changed.
- Addresses are opened only from the scanner's menu, an SSH tab's forward list and Connect to. An address in a Markdown file, an HTML preview, terminal output, an API response, AI output or a launch argument never opens a connection tab.
- Scanner: each host's menu lists Open in SSH and Open in SFTP for port 22, FTP or FTPS for 21, VNC for 5900 to 5910, the API client for 80, 443, 8080 and 8443 (a GET of `/`, sent only when the user presses Send), RDP for 3389 and Telnet for 23 once those milestones ship, Wake-on-LAN and Copy address. Scanner links carry the IP address, never a name the device announced.
- SSH tab: a running local port forward offers Open in API client and Open in browser for `http://127.0.0.1:<port>/`. Main builds the address from its own forward table and the forward's bind address, and the renderer sends only the forward's id. A dynamic forward offers Copy SOCKS address. Open transfer tab reuses the SSH session.
- Connect to: a command palette entry and a toolbar button take an address such as `ssh://admin@192.0.2.10:2222`, `user@host` (SSH), or a bare host (the user picks a kind). It shows the kind, the target and the saved session it will use, and lists recent addresses, with a Clear command and a setting that turns the list off. A password in the address (`user:password@`) is stripped with a message that offers the vault, because the recent list is stored in plain text. For `http://` and `https://` the list keeps scheme, host, port and path only. The query and fragment are dropped, since they often hold keys. A request opened from a link starts with no environment, no sign-in and no cookies.
- Not in this milestone: registering the app as the OS handler for these address forms, which would let any web page start a connection.

### Network tools (M5.11)

A `net-tools` tab with six tools, each on its own page of the tab ([record 0032](decisions/0032-workbench-links-and-it-tools.md)). The probes run in scan-host. The subnet calculator is plain code in the renderer. Ping, traceroute, port check and TLS take IPv4 and IPv6 targets. Every answer from the network (DNS records, certificate fields, traceroute output) is untrusted text: shown as text, with control characters removed and length capped.

- Ping: one host, continuous or a set count, with a chart of round-trip times, loss, and minimum, average and maximum. At most one probe a second. Same OS `ping` and exit-code rules as the scanner. Round-trip times are read from numbers only, so Windows output in any language works.
- Traceroute: the OS command (`traceroute -n` on macOS and Linux with `LC_ALL=C`, `tracert -d` on Windows, with `-6` forms for IPv6), at most 30 hops. Only lines that begin with a hop number are read, and from them only numbers, addresses and times, because Windows localizes the text [Likely]. Names come from our own reverse DNS lookups. One trace at a time. If the command is missing, the page says which package provides it. The Flatpak build hides traceroute if the sandbox cannot run it.
- DNS lookup: Node's `dns.Resolver`. Each query goes to one server, so the page can name it: the first system server from `dns.getServers()`, or one the user enters, which must be an IP address. A, AAAA, CNAME, MX, NS, TXT, SOA, SRV, CAA and PTR records, with the time taken. Queries time out after 5 seconds.
- Port check: one host and up to 100 TCP ports, with connect time or the error for each.
- TLS certificate: `tls.connect`, closed right after the handshake, which runs with verification off so an untrusted chain can still be shown. The host name goes as SNI. For an IP address no SNI is sent and a separate server name field is offered. Shows the chain, names, issuer, validity dates, days to expiry, protocol and cipher, and whether the chain is trusted, checked against Node's bundled roots plus the OS store from `tls.getCACertificates('system')`. On macOS that call returns only certificates with user trust settings, not the built-in roots, so the bundled roots cover public sites and the OS store adds local and company roots ([record 0035](decisions/0035-m5.11-network-tools.md)). The page says the answer can differ from a browser's. Nothing is sent after the handshake.
- Subnet calculator: IPv4 and IPv6, from an address and prefix or mask to the network, broadcast (IPv4 only), host range and count, with /31 and /32 handled, and a split into smaller subnets.
- Public targets need no confirmation, since checking a public host is what these tools are for. Range scans stay in the scanner with its rules.
- The tab restores with its inputs, not its results. Results copy as text.
- Not in the first version: whois, DNS over HTTPS, STARTTLS for mail protocols, continuous traceroute.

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
- RDP has its own viewer from M5.12 (section 4, "RDP viewer").

### RDP viewer (M5.12)

A tab that signs in to a Windows desktop, or any server that speaks RDP, and shows it like the VNC tab does ([record 0032](decisions/0032-workbench-links-and-it-tools.md)). Client only, so it needs no OS permissions and no signing.

- Library: IronRDP (MIT or Apache-2.0 [Likely]), written in Rust. Its protocol crates do no input or output themselves [Likely]. The spike picks one of three designs, tried in this order. (a) The protocol crates compiled to one WebAssembly file with a small wrapper of ours, run in rdp-host, which owns the socket through Node's `net` and `tls`. One build serves every target, and the password stays out of the renderer. (b) The same crates as a native Node-API module in rdp-host. (c) IronRDP's web client in the renderer, with a gateway of ours in main or a utility process. Design (c) puts the password in the renderer during sign-in [Likely], so it is chosen only if the spike shows a way around that, and it would need `'wasm-unsafe-eval'` in the window's policy.
- rdp-host sends screen updates to the tab over a MessagePort. For a connection through SSH, remote-host supplies the tunnel stream to rdp-host over a MessagePort, as it does for VNC.
- Sign-in: Network Level Authentication with a user name, password and domain from the vault, sent from main to rdp-host per connection. Sign-in uses NTLM inside Network Level Authentication [Likely]. Network Level Authentication is required by default. A server that offers only TLS sign-in asks first and never gets a saved password without that confirmation. RDP's old security without TLS is refused. A saved password is not sent to a host whose address changed.
- Server identity: the server's TLS certificate is shown on first connect and trusted on first use. A changed certificate is blocked with a warning that shows the old and new fingerprints. Windows replaces its own RDP certificate from time to time [Likely], so the user can replace the saved certificate from that warning, and the saved password is then not sent until typed again.
- Direct connections by default, since RDP is encrypted, with an option to go through a saved SSH session.
- The session starts in control, because it signs in to the user's own session. Clipboard text sharing is off by default. Resize uses the display control channel when the server has it and scales the picture otherwise. Send Ctrl+Alt+Del and full screen are in the toolbar.
- On restore the tab comes back as a placeholder with Reconnect.
- Not in the first version: sound, drive, printer and smart card redirection, RD Gateway, RemoteApp, multiple monitors, Kerberos-only domains, Microsoft Entra sign-in, Remote Credential Guard, and clipboard files or images.

### Telnet and serial console (M5.13)

- Telnet tab: a terminal tab over a TCP connection from remote-host, with its code in `packages/terminal/src/telnet`. Our own code handles echo, suppress go-ahead, window size and terminal type, and refuses every other option. It answers each option once per state change so a server cannot cause a reply loop, caps subnegotiation length, escapes byte 255 in both directions, and sends a fixed terminal type. Every connection shows a warning that the session is not encrypted, as plain FTP does. An option goes through a saved SSH session, as VNC does. Telnet passwords are never saved. A restored Telnet tab is a placeholder with Reconnect.
- Serial tab: `serialport` (MIT) in serial-host. The user picks a port from a list refreshed every two seconds while the picker is open, with speed, data bits, parity, stop bits, flow control, DTR and RTS on open, and the line ending sent for Enter. A break signal and a hex view are in the toolbar. On Linux a permission error names the `dialout` group. A restored serial tab is a placeholder with Reconnect and never opens a port by itself, since a port name can point at a different device after a restart. The Flatpak build leaves serial out, as it leaves out local terminals, because device access needs a permission Flathub reviewers may refuse [Likely].

### Typing into several tabs and snippets (M5.14)

- Typing into several tabs: the user picks terminal tabs of any kind (local, SSH, Telnet, serial) in one window, and keys typed in the focused one go to all of them. Each key and each paste is handed to every member's own terminal, which encodes it for its own modes and its own Enter setting. The fan-out happens in the renderer through each tab's existing input path, so no new IPC can write to a terminal. Each tab in the group shows a colored band and a label naming the group. The group ends on restart and when its last other tab closes. A tab that disconnects or moves to another window leaves the group. Adding a Telnet tab warns that keys go to it unencrypted. A paste goes through the multi-line warning once for the whole group, and the warning lists the tabs. Vault actions that type a secret and AI suggestions go to the focused tab only.
- Snippets: named commands with `{{variables}}` filled in at insert time, from the command palette or a terminal's toolbar. Kept in the user data folder, with export and import as a file. A snippet is inserted as a paste at the cursor, with no line ending added unless it is marked Run. A body or variable value with a line break goes through the multi-line paste warning. Control characters other than tab and line break are removed, including the sequence that ends a bracketed paste. Variable values are inserted as typed, with no quoting, and are never saved. An imported file is validated against a schema with size limits, and every imported snippet arrives with Run off. A Run snippet sent to a group of tabs asks first and lists them. A snippet that looks like it holds a token gets a warning. `scanForTokens` moves out of `packages/apiclient` into a shared package for this, so `packages/terminal` does not depend on the API client. Snippets cannot reference vault entries in the first version.

### Portable Windows build (M5.15)

- A zip for Windows x64 and arm64 with a `portable` marker file next to `Boafodesk.exe`. The marker is added to the zip in a step after packing, because the zip and the installer are packed from the same folder, and a test confirms the installer does not contain it.
- The portable check is the first thing main does, before the single-instance lock and before any code reads the user data path. When the marker is there, main sets the user data, logs and crash dumps folders to a `data` folder beside the exe, and sets `TEMP` and `TMP` for itself and its child processes to `data\temp`. If the folder is not writable the app says so and quits.
- It registers no file types, adds no Start menu entry, and shows an update notice with a download link instead of updating in place. M5 signs the exe inside the zip.
- Secrets need the master-password vault, as on Linux without a key store, and `safeStorage` is never called. The OS key on Windows belongs to the Windows user [Likely], so secrets saved on one PC would not open on another. Saved terminal scrollback uses the vault key while the vault is unlocked and is not saved while it is locked. Chromium's cookie key is also tied to the Windows user, so web sign-ins do not move with the folder.
- The user guide says Windows keeps its own record that the program ran.

### API client (M5.7)

An OpenAPI reader and a tool for building, sending and saving HTTP requests.

- Spec reader (`api-spec` tab): OpenAPI 3.0 and 3.1 and Swagger 2.0, in JSON or YAML, from a file or a URL the user types. Parsed and validated with @apidevtools/swagger-parser (MIT) in api-spec-host, a separate process per spec with a 20 second limit, a 10 MB cap and a YAML alias budget. Validation problems show as warnings and never stop a spec from rendering. Our own viewer, built on the theme tokens, lists operations by tag with their parameters, schemas and examples. Try it opens a request tab filled in from the operation and shows the full target URL before anything is sent.
- Specs are untrusted. `$ref` links to local files are not followed. Links to remote URLs are followed only after the user allows that origin, as with remote Markdown images, and are capped at 50 documents and 25 MB.
- Request tab (`api-request`): method, URL, path and query parameters, headers, JSON, form and raw bodies, and sign-in by basic, bearer token or API key. Environments hold `{{variables}}`. Copy as curl masks secrets.
- Responses: status, headers, size and total time, with the body in a read-only CodeMirror view (JSON formatted). HTML is never rendered. Bodies over 2 MB are saved to a temporary file with a random name, readable only by the user, offered through Save as and deleted when the tab closes. A running request can be cancelled.
- Transport: Electron's `net` module in api-host, chosen in the M5.7 spike ([record 0026](decisions/0026-m5.7-contracts.md)). It uses the OS certificate store and the system proxy. It refuses the Host, Content-Length, Keep-Alive, Transfer-Encoding, Proxy-Authorization and Referer headers, so the request tab rejects them. Certificates are checked, with a per-host opt-out tied to the certificate's fingerprint and confirmed in a dialog that warns. Our code follows redirects: when the origin changes it drops Authorization, Cookie and every header that holds a secret, and a cross-origin 307 or 308 asks first.
- Storage: collections are plain files in a project folder, one file per request, so they can live in git. Secrets are stored in the vault and referenced by name, never written to collection files. The renderer sends a secret to main once and keeps only its name. Each secret is bound to the origins it was sent to: the first send to a new origin asks in a dialog from main, because a collection from git is untrusted. A check warns when a collection file holds what looks like a token. Request history stays in memory, because responses carry tokens and cookies.
- Not in the first version: pre-request and test scripts (`node:vm` is not a sandbox), multipart and file bodies, OAuth 2 flows, client certificates, a timing breakdown, restoring the last response, and importing other apps' collections.

### File menu and opening files (0.8.5)

Open file (Ctrl/Cmd+O), Save (Ctrl/Cmd+S), Save as (Ctrl/Cmd+Shift+S) and dropping files on a window already open any file as a tab, without a project folder. They are hard to find: macOS has no File menu, the File menu on Windows and Linux holds only Settings and Quit, and the toolbar has no Open button. Version 0.8.5 makes them visible and lets the OS hand files to the app ([record 0029](decisions/0029-file-menu-and-viewers.md)).

- File menu on every OS (on macOS between the app menu and Edit): New Markdown, New code file, Open file..., Open recent, Add project folder..., Save, Save as..., Save all, Close tab. Each item runs the existing renderer command through `app:command`, so `MENU_COMMAND_IDS` gains these ids. Items stay enabled. A command that cannot run in the focused window does nothing, as it does from the command palette. Greying items out would need a state channel from every window and menu rebuilds on each focus and tab change.
- Windows: the window hides the native title bar for the app's own, and Windows then draws no menu bar, so the File menu above could not be reached with the mouse on Windows until 0.8.8. The title bar now has a menu button at its left, and F10 opens the same menu below it, through a `menu:showApp` channel that pops up the application menu in the sender's window. F10 typed into a terminal goes to the terminal. Alt alone does not open the menu. Linux keeps the native frame and its menu bar.
- Shortcuts: menu items show their shortcut text. On Windows and Linux they set `registerAccelerator: false`, so the menu does not take the key and the renderer keeps handling it [Likely]. On macOS a menu shortcut takes the key before the page, so the items show their shortcut only while no window is open, and then the menu runs the command once a window is ready ([record 0029](decisions/0029-file-menu-and-viewers.md), row A).
- Toolbar: an Open button next to New Markdown and New code file.
- Save all saves every tab with unsaved changes. A tab that has a file saves to it. An untitled tab asks with Save as, one at a time, and Cancel skips that tab and goes on.
- Open recent: the last 15 files opened through Open file, Open recent, a drop or the OS, newest first, with Clear recently opened. A dropped file joins the list only once it opens in a tab. The list is kept in main, in a JSON file in user data, and the menu, the command palette entry and the toolbar's menu open entries by their id. Main adds entries itself when it grants a path. No renderer call takes a path to add, so page script cannot use the list to gain access to a file. A missing file shows a message and leaves the list. A setting turns the list off and clears it. On macOS and Windows the list also feeds `app.addRecentDocument` (Dock menu and jump list), and Clear also calls `app.clearRecentDocuments` [Likely]. The menu is rebuilt when the list changes.
- Opening files from the OS: a file path on the command line at first launch, paths from a second launch, and macOS `open-file` events. A second launch resolves its paths against its own working folder and passes them through `requestSingleInstanceLock(additionalData)`, so main does not parse Chromium's own switches out of argv [Likely]. `open-file` is registered in `will-finish-launching` and calls `preventDefault`. Paths are queued until a window reports `window:ready`, and main opens a window first when macOS has none. Folders are ignored. Main grants access to each path, as for a dialog pick, and sends it to the focused window, or the first one, on a new main-to-renderer `app:openFiles` event, since `app:command` carries no path. The OS only hands over paths the user chose. A program that starts the app with a path could read that file itself, so this gives it nothing new.
- File associations, set in the electron-builder config: `md`, `markdown`, `txt`, `log`, `json`, `yaml`, `yml`, `toml`, `ini`, `conf`, `csv`, `xml`. Script types (`js`, `ts`, `ps1`, `sh`, `py`) are left out: on Windows they change what a double-click runs, and to macOS and Linux `.ts` is a video type. The app registers as an alternate handler: `LSHandlerRank` Alternate on macOS, MIME types in the Linux `.desktop` file and the Flatpak manifest. The per-user Windows installer registers none, because electron-builder writes associations only for a per-machine install ([record 0029](decisions/0029-file-menu-and-viewers.md), row B). AppImage has no install step, so it gets no associations. Flatpak may hand over document-portal paths instead of the real ones [Likely], so those are shown and stored as the portal gives them.
- Tab menu and file tree menu: Reveal in Finder (Show in folder on Windows and Linux), through `shell.showItemInFolder` for a granted path, and Copy path.

### File viewers (M5.9)

Tabs that show images, PDF files and HTML pages. They only show files: they do not edit or convert them. HTML and SVG are text, so the code editor stays their editor ([record 0029](decisions/0029-file-menu-and-viewers.md)).

- Which tab opens a file: each viewer registers file handlers. Raster images and PDF rank above the code editor's catch-all handler (priority 0), so they open in their viewer from Open file, the file tree, a drop, Open recent and the OS. Today the code editor refuses them as binary. The HTML preview and SVG handlers register below priority 0, since ties go to the handler registered first, so HTML and SVG open in the code editor by default. A Preview button in the code editor's toolbar for those two types opens the viewer in a split to the right, and the viewer reloads when the file is saved.
- Size limits: the workbench only offers a handler a file within its `maxBytes`, and the code editor accepts up to 512 MB. A viewer type over its viewer's limit would fall through to the code editor and fail as binary, so the workbench shows "This file is too large to view" for a known viewer type over its limit instead. From M5.16 the file opens in the binary view instead ([record 0033](decisions/0033-tree-and-binary-views.md)).
- Open with...: a command palette entry and a file tree menu item that lists every tab kind whose handler accepts the file. The workbench already opens a file with a given kind.
- Viewer tabs restore after a restart and move between windows like other tabs. Their state is the path plus zoom, page and scroll position. A file that has gone shows a message in the tab. The existing file watchers reload a viewer when its file changes on disk, and a viewer has no unsaved state, so it never asks before closing.
- Image viewer: PNG, JPEG, GIF (animated), WebP, AVIF, BMP and ICO, plus SVG through Open with or Preview. It loads through the existing `kd-file:` scheme, which serves only image types, only inside granted paths, up to 64 MB, and serves SVG with a sandbox policy so its scripts cannot run. `ico` joins the scheme's image types. Fit to window, actual size, zoom with Ctrl/Cmd and +, - or the wheel, drag to pan, a checkerboard behind transparent pixels, and the size and dimensions in the status bar.
- PDF viewer: pdf.js (`pdfjs-dist`, Apache-2.0) draws pages on canvases in the renderer, with its worker shipped in the app. Chromium's own PDF viewer is not used: it needs plugins and frames that the window's security settings turn off. Main reads the file for a granted path over IPC, capped at 256 MB [Guess]. Whether it sends the whole file or ranges on demand (pdf.js `PDFDataRangeTransport`) is settled in the spike, since a whole file is copied more than once on its way to the worker [Likely]. pdf.js runs with `isEvalSupported: false` and no scripting: its scripting sandbox file is not shipped and the viewer's scripting option is off, so a PDF's JavaScript and launch actions never run. A current version is pinned in the catalog, because pdf.js has had a script-execution bug before (CVE-2024-4367, fixed in 4.2.67 [Likely]). Its character maps, standard fonts and any WebAssembly decoders ship with the app. pdf.js fetches them by URL, which may fail for `file:` pages [Likely], so they reach it through its reader factory options fed over IPC if needed. Nothing is fetched from a network. Continuous scrolling that draws only the pages in view, go to page, zoom to fit width or page, find in the document, selecting and copying text, the PDF's bookmarks in the Outline view, and a password prompt for encrypted files (the password is not stored). Bookmarks need the tab contract's `reveal` location to carry a page, a contract change in M5.9. Links inside the document move to their page. Web links open in the browser under the existing `shell.openExternal` rules. Form fields and annotations are shown, not editable.
- HTML preview: a static preview with scripts off. Main serves the file through a new `kd-preview:` scheme, added to the app's single `registerSchemesAsPrivileged` call. A renderer asks for a token over IPC, and main makes one only for a granted path, again after a restart or a move to another window. The token is random lower-case hex in the host part (`kd-preview://<token>/<name>`), so relative links resolve, and main forgets it when the tab closes. Main resolves each request to its real path (`canonicalPath` and `isInside` from `packages/files`) and reads that path. A token serves the HTML file itself and, only when the file is inside a project folder or a granted folder, the HTML, CSS, image and font files below the file's folder. A file opened alone, for example from Downloads, gets only the file, and the tab says its images and styles load once its folder is added as a project folder. The page shows in an iframe with an empty `sandbox` attribute. Every response carries `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and its own policy, which names only that tab's origin: `sandbox; default-src 'none'; img-src kd-preview://<token> data:; style-src kd-preview://<token> 'unsafe-inline'; font-src kd-preview://<token> data:; base-uri 'none'; form-action 'none'`. Scripts, forms, plugins, popups and navigating the window are all blocked. Remote images, styles and fonts are blocked until the user allows them for that file, the rule Markdown images already follow, which adds `https:` to those three directives. The window's own policy changes from `frame-src 'none'` to `frame-src kd-preview:`.
- Links in the preview: today main cancels every navigation of a frame below the top one. That stays, with one exception: a frame may navigate to the exact `kd-preview://<token>/<name>` URL main issued for that tab, for its first load and each reload. Every other frame navigation is cancelled and, if it is an http, https or mailto URL, offered in the tab's status bar with an Open in browser button, under the `shell.openExternal` rules. Main cannot tell a click from a meta refresh, so nothing opens without that second click. Links within the page scroll to their target. Links with `target="_blank"` or `target="_top"` are blocked by the sandbox before main sees them [Likely] and do nothing. Pages that depend on JavaScript look broken, and the tab says it is a static preview. Files over 20 MB are not previewed.
- Not in the first version: next and previous image in a folder, printing, a dark mode for PDF pages, PDF forms that can be filled in, scripts in the HTML preview, following links to other local files, and viewing remote files from SFTP or FTP in a viewer.

### Tree and binary views (M5.16)

A tree view for XML and JSON files, and a binary view that shows any file as bytes, read in chunks so file size does not matter ([record 0033](decisions/0033-tree-and-binary-views.md)). Both live in `packages/viewers` beside the M5.9 viewers, show files without editing them, restore after a restart, move between windows and reload through the existing file watchers.

- Which tab opens a file: XML and JSON stay in the code editor by default, the rule HTML and SVG follow. The tree handlers register below priority 0 for `xml`, `xsd`, `xsl`, `xslt`, `wsdl`, `rss`, `atom`, `plist` and `svg`, and for `json`, `jsonc`, `geojson`, `webmanifest` and `har`. A Tree button in the code editor's toolbar for those types opens the tree in a split to the right, and Open with offers it. The tree reads the saved file and reloads on save, so unsaved edits show after the next save.
- Tree parsing runs in a worker in the renderer, loaded from the app's own files as the pdf.js worker is. Main never parses the bytes. The worker gets them through `viewer:bytes:read` in 1 MB chunks, so no channel that returns a whole file is added. XML goes through `@xmldom/xmldom`, already in the catalog, after the worker decodes the bytes from the BOM or the XML declaration. No external entity, external DTD or XInclude is loaded, and entities declared inside the file are not expanded [Likely, checked in the spike]. The packaged window's policy comes from a `<meta>` tag that a worker may not inherit [Likely], so the spike also checks that `fetch` and `importScripts` fail from the worker. They did not, so the worker removes its network and worker functions before any other code runs. The parser stays the main guard, since this is not a sandbox ([record 0036](decisions/0036-m5.16-tree-and-binary-views.md)). JSON goes through `jsonc-parser` (MIT), which keeps an offset for every node, so numbers show as written even above 2^53 and repeated keys are flagged. Error offsets become a line and column. `.json` files refuse comments and trailing commas, and `.jsonc` files allow them.
- The tree: expand and collapse, child counts, XML attributes, namespaces, text, CDATA, comments and processing instructions, find in the tree, copy a node's path (`/root/item[3]/@id` for XML, `$.items[2].id` for JSON) and its value, and Go to source, which reveals the node's line in the code editor. Only visible rows are drawn. A file that is not well formed shows its errors with Go to source. For XML that is the first error that stops parsing and any warnings before it. Format document for JSON is a code editor command through `jsonc-parser`'s formatter, which changes only whitespace [Likely] and uses the file's indent settings. XML is not formatted, since whitespace inside mixed text can carry meaning.
- Tree limits: 50 MB of file, and 2,000,000 nodes for JSON or 750,000 for XML, set in the spike ([record 0036](decisions/0036-m5.16-tree-and-binary-views.md)). XML has the lower limit because the parser builds a whole document first. Over either, the tree says the file is too large for it and the code editor still opens the file, since the tree handlers do not set `finalWhenTooLarge`.
- Binary view, Hex mode: the offset, 16 bytes in hex, and the same bytes as characters, with a dot for each byte that does not print. Text mode: the bytes decoded in UTF-8, UTF-16 LE or BE or a single-byte encoding through the renderer's `TextDecoder`, with control characters shown as symbols. A page read at any offset may start inside a character, so pages resync on a UTF-8 lead byte or an even offset and hold back an incomplete tail. Multi-byte encodings such as Shift_JIS are left out [Likely]. Hex is the default for binary files and Text for text files over the code editor's limit.
- When the binary view opens: from Open with for any file, and in place of a refusal, with the reason in the status bar. The workbench picks a handler in the renderer by extension and size before main reads the file, so there are three paths. The binary handler registers for `*` with no size limit at priority -100, so it wins for a file over the code editor's 512 MB limit. For a file over a viewer's limit, such as a 300 MB PDF, the image and PDF handlers keep `finalWhenTooLarge` and `openFile` opens the binary view where it throws `FileTooLargeError` today. For binary content, `file:stat` reports `looksBinary` from the first 8 KB, with the UTF-16 BOM exception the text decoder has, and `openFile` skips the code editor when it is set and no tab kind was asked for. `file:read` returns a `binary` reason instead of an error, so a restored code tab or an Open with choice offers Open in binary view. This replaces the M5.9 message "This file is too large to view".
- Reading in chunks: a new `viewer:bytes:read` channel returns at most 1 MB from an offset of a granted regular file, checked on the path as given and on its real path, as `viewer:pdf:read` is. Directories, device files and named pipes are refused. Main opens, reads and closes the file for each request, so no file handle outlives a tab. The renderer caches at most 64 pages of 64 KB and draws only the rows in view. A 4 GB file has 268 million hex rows, more than the tallest element Chromium draws [Likely], so the scroll bar is scaled and maps to a byte offset, and rows are laid out forward from that offset. The tab's saved state is a byte offset, so the view never counts the lines of the whole file. Offsets are whole numbers up to 2^53 - 1. A file that grows or shrinks on disk shows a Reload bar, and a read past the new end returns what is there.
- Go to offset (decimal or hex), select bytes, and copy a selection as hex or text, up to 1 MB.
- Search: hex bytes or text, up to 1 KB, run in main in 1 MB chunks that overlap by the pattern's length less one byte, with progress, cancel and one search per tab at a time. Main reads the bytes but does not parse them. For text the renderer sends the text and the encoding name and main encodes it with `iconv-lite`, since `TextEncoder` writes only UTF-8. The search channel has the read channel's grant and file type checks, and a search ends when its tab or window closes. If the spike shows a 4 GB search delays other IPC by more than 50 ms [Guess as a mark], search moves to a worker thread.
- The binary view is strictly read-only and will not gain editing, so a user cannot corrupt a binary or very large file by mistake ([record 0033](decisions/0033-tree-and-binary-views.md), row 13). It has no edit mode and no Save or Save as, Save all skips it, and main opens files for it for reading only. No channel that writes bytes to a file is added. A file never moves from it to the code editor by itself, so a binary file cannot be saved back as text.
- Not in the first version: multi-byte encodings other than UTF-8 and UTF-16 in Text mode, XML formatting, XPath queries, schema validation, XSLT, JSON Lines and JSON5, and remote files from SFTP or FTP.

### AI assistant (M5.8)

Optional help from a language model in the editors, the terminals and the API client ([record 0028](decisions/0028-ai-assistant.md)). It is off by default. Nothing works and nothing is sent until the user turns AI on in Settings, chooses a provider and confirms the first request of each feature. The model only writes text. It never runs a command, sends an API request, saves a file or changes a setting by itself.

Process model:

- A new `ai-host` utility process sends every AI request, through Electron `net` with its own in-memory session `ai`. Main forks it when a request starts and stops it after 60 seconds with nothing running, as with api-host. When the user turns AI off, main kills ai-host, calls `closeAllConnections()` on the `ai` session (killing the process cancels its requests, but idle pooled connections live in the network service and can stay open [Likely]), and refuses all `ai:*` IPC from then on.
- Main owns the rules. It reads the AI settings itself and never trusts a renderer's claim that AI is on. It holds the provider keys, checks consent, enforces the never-read file patterns against the path it opened each file for, redacts, builds the prompt, applies the token caps and keeps the request log. ai-host gets a finished HTTP request with the key already in its header, sends it, parses the stream and reports text, usage and errors. It never reads the vault, files or settings.
- Renderers gather the context (text near the cursor, a selection, terminal lines), show ghost text, panels and previews, and never see a key or open a connection. Main treats everything a renderer sends as untrusted, so a compromised renderer cannot skip a rule or grant its own consent.
- Why not reuse api-host: its session carries per-host certificate exceptions and runs requests from collections that may come from git. A separate process means "AI off" can be checked by its absence, and an API client bug or crash cannot touch AI traffic, or the other way round.
- What is reused: the `Transport` interface, the `net` transport and the chunk queue from `packages/apiclient/src/host`, exported through a new `@boafodesk/apiclient/transport` subpath. That brings the OS certificate store, the system proxy, refused sign-in prompts and the cancel behavior the M5.7 spike measured. Moving the transport and the token scan into a shared package is a recorded follow-up (decision 0028, item 9).
- Network rules for AI requests: strict certificate checks with no per-host exception in the first version. Any 3xx answer is an error and is never followed, so a key cannot reach another origin. Loopback means a literal address in 127.0.0.0/8, `::1`, or exactly `localhost`. A host name that only resolves to a loopback address counts as remote. Plain http to loopback is allowed. Plain http to any other address warns at the first request of each session, as plain FTP does, and inline completion is refused there, because the text and any key travel unencrypted.

Provider interface (`packages/ai/src/shared`). One adapter per wire format, pure functions with no I/O, so cloud and local models plug in the same way and every adapter is unit-tested against recorded streams:

```ts
interface AiAdapter {
  id: 'openai-compatible' | 'anthropic' | 'ollama';
  chat(request: AiChatRequest, provider: AiProviderConfig): TransportRequest;
  fim?(request: AiFimRequest, provider: AiProviderConfig): TransportRequest; // fill in the middle
  models?(provider: AiProviderConfig): TransportRequest;
  parseModels?(body: string): AiModelInfo[];
  parseStream(body: AsyncIterable<Uint8Array>): AsyncIterable<AiEvent>; // text, usage, done, error
}
```

Main calls `chat` or `fim`, adds the key, and hands the `TransportRequest` to ai-host. Streams are parsed by our own server-sent events reader (OpenAI-compatible, Anthropic) and newline-delimited JSON reader (Ollama). A provider in Settings is a preset (adapter, base URL, auth style, whether a key is needed) plus the user's model names and key. Wire details the adapters handle: Anthropic needs the `anthropic-version` header and a `max_tokens` value on every request [Likely]. Newer OpenAI models take `max_completion_tokens` instead of `max_tokens`, and reasoning models can spend a small output cap before writing any text [Likely], so presets mark which models suit inline completion. OpenAI-compatible streams carry usage only when `stream_options.include_usage` is set, and many local servers never send it [Likely].

| Provider | Adapter | Default endpoint | Key | Support |
|----------|---------|------------------|-----|---------|
| OpenAI | openai-compatible | `https://api.openai.com/v1` | Bearer | First-class |
| Anthropic | anthropic | `https://api.anthropic.com/v1` | `x-api-key` | First-class |
| Google Gemini | openai-compatible, through Gemini's OpenAI-compatible endpoint [Likely] | `https://generativelanguage.googleapis.com/v1beta/openai` [Likely] | Bearer | First-class |
| Ollama | ollama (native API, for fill in the middle and `keep_alive`) | `http://127.0.0.1:11434` [Likely] | None | First-class |
| Docker Model Runner | openai-compatible | `http://127.0.0.1:12434/engines/v1` [Likely], with host TCP access turned on in Docker [Likely] | None | First-class |
| LM Studio, llama.cpp server, vLLM, LocalAI, Jan | openai-compatible | Each tool's usual local port on 127.0.0.1 [Likely] | Optional | Preset |
| Mistral, OpenRouter, Groq, DeepSeek, xAI, Together | openai-compatible | Each service's documented base URL | Bearer | Preset |
| Azure OpenAI | openai-compatible | The resource's `/openai/v1` URL only [Likely]. Older deployment URLs with `api-version` are not supported | `api-key` [Likely] | Preset |
| Any other OpenAI-compatible endpoint | openai-compatible | Typed by the user | Bearer, a custom header name, or none | Generic |

First-class means a tested preset with recorded fixtures in CI, a manual check in the release checklist and a line in the user guide. Presets are the generic adapter with a filled-in URL and are tested only through the generic fixtures. Not in the first version: AWS Bedrock (requests need SigV4 signing) and Google Vertex AI (needs OAuth). Users can reach both through an OpenAI-compatible gateway.

Ollama defaults to 127.0.0.1 because `localhost` can resolve to `::1` while Ollama listens on IPv4 only [Likely].

No vendor SDK. Each wire format is one POST and a stream, about 150 lines per adapter. The vendor SDKs bring their own fetch stack, which would skip Electron `net` and with it the OS certificate store, the system proxy and the cancel behavior the M5.7 spike measured ([record 0026](decisions/0026-m5.7-contracts.md)). They would also add dependencies that change on each vendor's schedule. The official OpenAI and Anthropic SDKs are under permissive licenses [Likely], so the license check is not the reason. M5.8 adds no new runtime dependency.

Settings (an "AI assistant" section in the Settings tab):

- AI assistant: off (the default) or on. Off hides every AI menu item, command, ghost text and panel in every window, and main stops all AI traffic as above.
- Provider: none selected until the user picks one. There is no default. With AI on and no provider, every AI command opens this section with "Choose a provider first" and sends nothing.
- Per provider: base URL, a chat model and an optional completion model (a small fast model for inline completion), and the key. The key field is write-only, as in the API client: main stores it in the vault under `ai:<providerId>:key`, bound to the provider's origin, and the renderer keeps only the fact that a key exists. Changing the base URL to another origin clears the binding and asks again.
- Test connection and List models: each sends one request only when clicked (a model list call, which carries the key but no user content). Find local servers probes the usual loopback ports of the local runtimes in the table, again only when clicked. There is no background polling.
- One switch per feature. Explicit features (rewrite, summarize, explain, command suggestion, explain last error, the API client features) are on once AI is on. Inline completion in the editors and in the terminal is off until switched on, because it sends text on every pause in typing.
- Context options: include the file name (off), include the last 20 terminal lines with command suggestions (off), file patterns that AI never reads (with defaults, below).
- Preview: "first time for each feature with each provider" (the default) or "every request".
- Token budgets per cloud provider, tokens used today, a "Requests this session" log, and Forget consents.
- Each provider row links to that provider's own data and retention policy. The app makes no claim about what a provider keeps.

Data flow for one request:

1. A tab asks through `context.ai` (a new optional member of `TabContext` in `packages/contracts`), naming the feature and passing typed context parts, for example `{ kind: 'selection', text, language }`.
2. Main checks in order: AI on, provider chosen, feature on, the tab's file against the never-read patterns, vault state (below), the token budget. Any failure returns a typed error and nothing is sent.
3. Main redacts the parts, then trims them to the feature's size limit at a line boundary. Redacting first means a limit can never cut a secret in half and send a piece that no longer matches. The tab sends a window somewhat larger than the limit for this reason.
4. Main builds the prompt from versioned templates in `packages/ai/src/main/prompts`. Context is wrapped in labeled blocks and the system text says block content is data. That wording is a weak defense against planted instructions. The real controls are in "Model output" below.
5. If this feature with this provider and origin has no consent yet, or the preview setting is "every request", main sends the exact redacted payload to the tab with a one-time consent token bound to a hash of that payload, and waits. Send returns the token. Main accepts it once, only for that payload.
6. Main charges an estimate (characters divided by 4 [Guess]) to the budget, resolves the key, sends the request to ai-host, and streams text back to the tab with a sequence number, so a late answer to an old request is dropped. When the provider reports usage, main replaces the estimate. A cancelled request keeps the estimate, because the provider still bills the input.
7. Main adds the redacted payload and the answer to the in-memory request log. The key never appears there, and main runs every provider error message through the redactor, key included.

What leaves the machine, per feature. Size limits are first guesses, to be tuned in the spike [Guess]:

| Feature | Sent | Never sent |
|---------|------|------------|
| Inline completion (editors) | Up to 6 KB before the cursor and 2 KB after it, the language, the file name if that option is on | File path, other files, anything from files that match the never-read patterns |
| Rewrite, summarize | The selection, or the whole document up to 32 KB, and the instruction | File path |
| Explain selected code | The selection, the language, up to 40 lines around it | File path |
| Terminal inline completion | The command typed so far, read from the screen between the prompt marks, the shell, the OS family | Other screen contents, the folder, the SSH host name |
| Command suggestion | The user's request, the shell, the OS family, the last 20 screen lines if that option is on | Environment variables, the folder |
| Explain last error | The last command, its exit code and the last 4 KB of its output, the shell, the OS family | Earlier output |
| Draft a request from a spec | The user's goal and the chosen operation from the spec: method, path, parameters, request schema up to 4 levels, server URLs | Environment values, secrets, other operations |
| Explain a response | Method, URL with query values masked, status, headers without Authorization, Cookie, Set-Cookie and other secret headers, the first 8 KB of the body | Spooled bodies past 8 KB, the request's secrets |

With a loopback provider the payload stays on this machine. A provider on another address, a LAN host included, counts as leaving the machine, and the preview says where it goes.

Redaction (main, before the preview, so the preview shows what is sent):

- Vault values. Main gets every value in the vault through a main-only function passed to the AI module at registration (not a new `SecretStore` method, so no other package can list secrets). Each value is matched raw, percent-encoded, and in base64 at all three byte alignments, so a value inside a longer base64 string such as an encoded `user:password` is still found. The API client's `Redactor` matches one alignment only and gets this extension. Values shorter than 6 characters are skipped, since they would match ordinary text.
- Token patterns. The API client's token scan (`packages/apiclient/src/shared/token-scan.ts`, exported through a subpath like the transport) runs on every part with AI options: `/` is added to the candidate characters, so keys that contain it are caught, and `{{...}}` references are not skipped. A separate rule masks everything from a `-----BEGIN ... PRIVATE KEY-----` line to its END line, because the scan alone matches only the BEGIN line.
- .env and config style content: values whose name contains KEY, TOKEN, SECRET, PASSWORD, PASSWD, PWD, PASS, PRIVATE, CREDENTIAL, AUTH or DSN are masked in `NAME=value`, `export NAME=value`, YAML `name: value` and JSON `"name": "value"` forms.
- Files AI never reads: `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.kdbx`, `id_*` and everything under `.ssh/`, `.netrc`, `.npmrc`, `.pgpass`, `.git-credentials`, `.kube/config`, `*.tfvars`, `*.tfstate`, `credentials*`, plus the user's own patterns. Files opened over SFTP are checked by their remote name. AI commands are disabled in those tabs, with the reason shown.
- Terminal text. Rows that xterm.js marks as wrapped are joined before matching, so a token split across two rows is still caught. The command typed so far is read from the screen, never from keystrokes, so input the shell does not echo (a password at a sudo prompt) is never sent. Context capture also pauses while the last line looks like a password or passphrase prompt.
- API responses: secret headers are dropped, the body goes through the token scan, and the request's own resolved secrets go through the `Redactor` as in M5.7.
- Placeholders are numbered (`<redacted:1>`, `<redacted:2>`). When a rewrite comes back, main puts the original values back in place of the placeholders before the diff preview, so Accept never writes a placeholder over a real secret. If the model dropped or changed a placeholder, the preview flags it and Accept stays off until the user edits it.
- Vault locked, or no secret backend: main cannot read the vault values, so requests to any provider that is not on loopback are refused with "Unlock the vault to use AI with this provider". Loopback providers still work with the pattern rules only.
- Redaction is a backstop and cannot promise that nothing private is sent. A password written in plain words in a selected paragraph will go out. The preview and the user guide say so.

Preview and consent. The first request of each feature to each provider shows a dialog with the exact payload (the system text, the context with redactions highlighted, the model, the destination URL), its size and an estimated token count, and Send and Cancel. Send stores consent for that feature, provider and origin. Consent is asked again when the base URL moves to another origin, when the user turns on a context option that widens what the feature sends, and when a prompt template version sends more kinds of context. Why not every request: inline completion would be unusable, and repeated prompts teach people to click through. Why not once per provider: a user who agreed to send a selection has not agreed to send terminal output. Inline completion cannot pause for a dialog, so switching it on shows a sample payload built from the current file. The "every request" setting exists for users who want it, and the request log shows every payload sent this session.

Model output:

- Always text. Explanations render as Markdown through the same sanitizer as the Markdown editor. Remote images are never fetched, and links open only after a confirmation that shows the URL.
- Editor changes (rewrite, inline completion) appear as ghost text or a diff preview and apply only on Accept. Each one is a single undo step.
- Terminal suggestions are one line. A suggestion with a line break is shown as text with Copy and cannot be inserted. Before display, escape sequences, C0 and C1 control characters (tab included, since it would start shell completion), bidirectional controls and zero-width characters are removed.
- Insert is offered only when OSC 133 marks show the cursor at a prompt (between the prompt end and command start marks) and the terminal is on its normal screen, not the alternate screen of a full-screen program. Text then goes to the prompt with no line ending, as a bracketed paste when the shell turned that mode on, so the user still presses Enter to run it. Without the marks, suggestions offer Copy only.
- Commands that delete, format, change ownership or permissions of large trees, or pipe a download into a shell are flagged in the warning color. The flag only warns. It blocks nothing.
- API drafts open in a new unsaved request tab and are never sent. Every `{{` in model output is escaped, as Try it escapes spec text, so a hostile spec cannot make the model insert a reference to a stored secret. The secret origin check from M5.7 still applies when the user sends.
- AI is never offered inside security prompts: unknown or changed host keys, certificate trust, secret origin dialogs and the vault password.
- No tool calling or agents in the first version. The model cannot ask the app to do anything.

Inline completion latency budget [Guess, set by the spike]:

- Trigger after 200 ms with no typing, only with the cursor at the end of a token or line and no selection. One request in flight per tab. The next keystroke cancels it.
- While the user types characters that match the ghost text, the same completion stays and no new request goes out.
- The prefix window starts at a line boundary and moves in steps of whole lines, so a local server can reuse its prompt cache between requests [Likely]. A window that slides one character per keystroke would defeat that cache.
- From the end of the pause to the first ghost character, with a warm model: p50 under 500 ms and p95 under 1,000 ms with a local model, p50 under 1,000 ms and p95 under 2,500 ms with a cloud model. Past 3 seconds the request is dropped without a message.
- Output capped at 64 tokens and three lines, cut at the first blank line. Fill in the middle in the first version only through Ollama's native API, falling back to a chat prompt for models without an insert template [Likely]. Other providers use a chat prompt with prefix and suffix blocks, which is slower and less exact [Likely].
- Keystroke latency must stay inside the existing 15% regression gate with AI on. All AI work in the renderer is asynchronous and never blocks input.

Cost controls:

- Output caps per feature: 64 tokens for inline completion, 512 for explanations and suggestions, 2,048 for rewrite and summarize.
- Two daily token budgets per cloud provider, counted as in step 6 of the data flow and kept across restarts: 2,000,000 tokens for inline completion and 500,000 for everything else [Guess, both]. A notice appears at 80%. At a budget, those requests stop until midnight local time, with a message and a link to raise it. Loopback providers have no budget by default.
- Inline completion is the main cost. At one request per pause with 2,000 tokens of context, an hour of steady typing can send several hundred requests and around a million input tokens [Guess], which is why it starts off and has its own budget.
- Settings shows tokens used today per provider. It shows no money amounts, because prices change and differ by model.
- A 429 or 503 answer to an explicit request is retried once after its Retry-After, at most 10 seconds. Inline completion is never retried.

Offline: loopback providers work with no network. With a cloud provider and no network (`net.isOnline()` false, or a connection error), inline completion stays quiet and explicit commands show "Provider unreachable". Nothing is queued and nothing is sent later. A local server that is down gives "Could not reach the model server at" followed by its URL, with a link to Settings.

Terminal context: xterm.js has no built-in OSC 133 support, so the terminal registers its own handler and places markers [Likely]. A one-click snippet for zsh, bash, fish and PowerShell turns the marks on, like the OSC 7 snippet. Bash needs `PS0` or a DEBUG trap for the command start mark, so its snippet is harder than the OSC 7 one [Likely]. Without the marks, terminal inline completion is unavailable, suggestions offer Copy only, and Explain last error works on the selection or the last 50 lines. SSH tabs work the same way, with the snippet added on the remote side.

Not in the first version: a free-form chat panel, project-wide indexing or embeddings, images (so no AI in the VNC viewer), tool calling, voice, and providers that need SigV4 or OAuth.

Tests:

- Unit: each adapter against recorded streams (text, usage, missing usage, errors, a stream cut halfway), the server-sent events and NDJSON readers, redaction against a corpus that includes public secret-scanner test fixtures under a permissive license and an ordinary-code corpus for false positives, placeholder restore, prompt templates, the consent token, budget accounting, terminal suggestion cleaning, the loopback rule.
- A mock provider server in the test suite that speaks all three wire formats, can be slow, can redirect, can fail and records every byte it receives. The redaction and AI-off acceptance tests read its recordings.
- End to end: every feature against the mock server with AI on, the preview flow, cancel on keystroke, AI off in the middle of a stream, forged `ai:*` IPC from a window.
- Manual, in the release checklist: each first-class provider on at least one OS, and Ollama on each OS.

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

### Current status (as of `v0.8.15`, 2026-12-20)

| Milestone | Status | Release / note |
|-----------|--------|----------------|
| M0 Foundation | Shipped | Foundation (no user release) |
| M1 Editor workbench | Shipped | `v0.1` |
| M2 Terminals, SSH, vault, SFTP sidebar | Shipped | `v0.2` |
| M3 File transfer | Shipped | `v0.3` |
| M4 Speed dashboard | Shipped | `v0.4` |
| M4.5 Rename to Boafodesk | Shipped | `v0.5` |
| M4.6 Polish and themes | Shipped | `v0.6` |
| M5 IP scanner (unsigned) | Shipped | `v0.7.0` |
| M5.5 UI polish | Shipped | `v0.7.1` to `v0.7.4` |
| M5.6 VNC viewer | Shipped | `v0.8.0` to `v0.8.1` |
| M5.7 API client | Shipped | `v0.8.2` to `v0.8.4` |
| 0.8.5 File menu and opening from OS | Shipped | `v0.8.5` to `v0.8.6` |
| M5.9 File viewers (image, PDF, HTML) | Shipped | `v0.8.7` to `v0.8.10` |
| M5.10 Links between tools | Shipped | `v0.8.11` |
| M5.11 Network tools | Shipped | `v0.8.11` |
| M5.16 Tree and binary views | Shipped | `v0.8.11` |
| `v0.8.12` / `v0.8.13` polish and `File > New` | Shipped | `v0.8.12` to `v0.8.13` ([record 0039](decisions/0039-move-new-toolbar-to-file-menu.md)) |
| Preview tabs and active tab kept in view | Shipped | `v0.8.14` ([record 0040](decisions/0040-preview-tabs.md)) |
| Arrow keys show files in the shared tab | Shipped | `v0.8.15` ([record 0041](decisions/0041-show-files-with-the-keyboard.md)) |
| M5.15 Portable Windows build | Pending | Next (per [record 0037](decisions/0037-milestone-order-after-m5.16.md)) |
| M5.14 Multi-tab typing and snippets | Pending | After M5.15 |
| M5.12 RDP viewer | Pending | After M5.14 |
| M5.8 Opt-in AI assistant | Pending | After M5.12 |
| M5.13 Telnet and serial console | Pending | After M5.8 |
| M5 Signing, notarization and 1.0 | Pending | Pre-1.0 signed `0.9` RC, then `1.0.0` |
| M6 LAN remote assistance | Pending | After `1.0` |

### Unsigned until M5

Releases v0.1 through v0.8.15 ship unsigned, to keep costs at zero until the product is ready for wider use. What that means for users:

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

### 0.8.5: File menu and opening files

Design in section 4, "File menu and opening files" ([record 0029](decisions/0029-file-menu-and-viewers.md)). One branch, no streams: `apps/desktop` (menu, OS paths, file associations), `packages/workspace` (Open button, Save all, Open recent entry, tab menu items), `packages/files` (recent list, reveal and copy path) and `packages/contracts` (the new menu command ids and the `app:openFiles` event). It needs no signing and runs before M5.9 and M5.8.

Acceptance: every File menu item runs its command on each OS; each shortcut runs its command exactly once on each OS, with focus in the Markdown editor, the code editor, a terminal, and on macOS with no window open; a launch with a file path opens it, and a second launch with a path, given relative to its own folder, opens it in the running window; on macOS an `open-file` event before and after the app is ready opens the file, and one with no window open opens a window; a folder passed by the OS is ignored; Open recent lists three opened files in order after a restart, Clear empties it, and a missing file shows a message and leaves the list; a call from page script cannot add a path to the list or gain access to a path; Save all saves two changed files and asks once for an untitled tab, and Cancel skips it; the electron-builder config test checks the associations and the alternate rank. The release checklist adds a check on a clean Windows install that the app did not become the default for any type.

### M5.9: File viewers (v0.8.x)

Design in section 4, "File viewers" ([record 0029](decisions/0029-file-menu-and-viewers.md)). Like M5.6 to M5.8 it needs no signing. It runs after 0.8.5 and before M5.8. If the signing accounts arrive first, M5 goes ahead and this milestone ships after 1.0.

Opens with a spike of two to three days, each part with a pass mark:

- pdf.js in the packaged app, which loads from `file:` with its policy in a `<meta>` tag. Record the policy the worker really runs under, since it may differ from the development build that gets a header [Likely]. Prove a real worker runs, not pdf.js's quiet fallback to the window's own thread, and that the worker makes no network request. A 1,000-page file shows its first page in under 2 seconds on the owner's Mac [Guess as a pass mark], and memory stays under 500 MB while scrolling end to end [Guess], measured with both whole-file and range reads.
- WebAssembly: newer pdf.js versions decode some images with it. Check whether it runs under the worker's real policy, and whether the JavaScript fallbacks are good enough if it does not. Record the choice.
- PDF fixtures we create ourselves: JavaScript actions, a launch action, a font program built to run script (the CVE-2024-4367 pattern), an encrypted file, a damaged file, a CJK document without embedded fonts, a document using a standard font it does not embed, and JPEG 2000 and JBIG2 images. Nothing runs, nothing reaches a network, the damaged file shows an error, and the others render correctly with the character maps and fonts shipped in the app.
- HTML preview: fixtures with `<script>`, event handler attributes, `javascript:` links, a meta refresh to an https URL, `<base href>`, `<object>`, `<embed>`, forms, CSS `@import` of a remote URL, links with `target="_blank"` and `target="_top"`, and an SVG with script. No script runs, no browser opens, a mock server sees no request while remote content is blocked, the frame cannot navigate the window, the first load and a reload on save show the page, and `../` paths and links out of the folder get nothing. A file opened alone loads none of its neighbors, and a file in a project folder loads its CSS and images. With remote content allowed, the mock server sees no Referer header and no token.

Streams, each in its own worktree from `milestone/m5.9`:

- S1 main and contracts (`packages/viewers` main side, `packages/files`, `packages/contracts`, `apps/desktop`): the `kd-preview:` scheme and its tokens, the PDF read channel, the frame navigation rule and the Open in browser offer, the window policy change, `ico` in `kd-file:`, a page in the `reveal` location. Security-sensitive, so it runs on the most capable model (section 8).
- S2 image and PDF viewers (`packages/viewers` renderer side): both tabs, their handlers, bookmarks in the Outline view.
- S3 HTML preview and workbench (`packages/viewers`, `packages/workspace`, `packages/editor-code`): the preview tab, Open with, the Preview button, the too-large message, the user guide section and screenshot scenes.

Acceptance: every supported image type opens from Open file, the file tree, a drop and the OS; a 70 MB PNG and a 300 MB PDF show "This file is too large to view" and do not open in the code editor (from M5.16 they open in the binary view); an SVG with a script opens in the code editor by default, and Open with draws it without running the script; the spike's PDF and HTML fixtures pass in the packaged app on every OS; the PDF bookmarks show in the Outline view and find in the document works; a saved change to an open HTML file shows in its preview within one second; image, PDF and HTML preview tabs come back after a restart with their zoom and page, and move between windows; axe finds no failures and zoom, page and find work from the keyboard; the license check passes with pdf.js.

### M5.10: Links between tools (v0.8.x)

Design in section 4, "Links between tools" ([record 0032](decisions/0032-workbench-links-and-it-tools.md)). Like M5.6 to M5.9 it needs no signing. It runs after M5.9 and before M5.11 and M5.8. M5.10 and M5.11 together are capped at two working sessions. If they run over, M5.8 starts and the rest follows it. If the signing accounts arrive first, M5 goes ahead, and any of M5.10 to M5.15 not yet started ships after 1.0 in a 1.x release, with M6's version moving up to follow them.

One branch, no streams: `packages/contracts` (the address contract and parser), `packages/workspace` (Connect to, recent addresses), `packages/netscan` (host menu), `packages/ssh` (forward actions), and the handlers in each connection package.

Acceptance: every address form opens its tab with the fields filled in and sends nothing before the user confirms, unless a saved session matches exactly; a saved session for host A is not used for host B on the same port; forged IPC that pairs a saved session's id with a different host sends nothing; the hostile address table is refused; `user:password@` is stripped and the password is not in the recent list, logs or session state; an `https://` address with `?api_key=` is in the recent list without its query; each scanner action opens the right kind for the open port; Open in API client from a local forward reaches a mock server through the forward; a launch with `ssh://host` as an argument, and a click on an `ssh://` link in a Markdown file, an HTML preview and terminal output, open no connection tab; the app does not register as an OS handler for any address form.

### M5.11: Network tools (v0.8.x)

Design in section 4, "Network tools" ([record 0032](decisions/0032-workbench-links-and-it-tools.md)). Runs after M5.10 and before M5.8. One branch: `packages/netscan` (the tab and scan-host jobs) and `packages/contracts`.

Acceptance: ping, traceroute and port check give the right results against the scanner's Docker network in CI and on the in-process stubs on macOS and Windows; ping parses recorded Windows output in at least two languages; traceroute parses recorded output from each OS, including a localized Windows sample, and a missing traceroute command gives the install message; DNS lookup returns every record type from a test DNS server in a container, loaded with a zone file that holds all ten types, and from a chosen server; the TLS page reports a trusted chain for a certificate from a test root passed in by the test, reports an expired certificate and a name mismatch as such, and shows the chain of the mock server's self-signed certificate as untrusted; the subnet calculator matches a table of IPv4 and IPv6 cases; ping never sends more than one probe a second; a crash in scan-host ends only the running tool.

### M5.16: Tree and binary views (v0.8.x)

Design in section 4, "Tree and binary views" ([record 0033](decisions/0033-tree-and-binary-views.md)). Like M5.9 to M5.15 it needs no signing. It runs after M5.11 and before M5.8, and is planned as one working session [Guess]. If it runs over, the binary view ships and the tree stream finishes after M5.8. If M5.10 and M5.11 overrun and M5.8 starts first, M5.16 runs after M5.8. If the signing accounts arrive first, M5 goes ahead and M5.16 ships after 1.0 with the rest of M5.10 to M5.15. The new dependency, `jsonc-parser`, is committed first with the contracts.

Opens with a spike of one to two days, each part with a pass mark:

- XML fixtures we create ourselves: nested entity expansion ("billion laughs"), an external entity naming a local file and one naming a mock HTTP server URL, an external DTD, XInclude, an `xml-stylesheet` instruction, a file that is not well formed, and a UTF-16 file. No file is read, the mock server sees no request, no entity is expanded, and the worker's memory stays under 50 MB for the expansion fixture [Guess]. In the packaged app, `fetch` and `importScripts` to the mock server from the worker fail. If they succeed, the record says the parser is the only guard. If `@xmldom/xmldom` fails any of these or the memory mark below, the tree uses `saxes` (ISC) to build a compact tree, a new production dependency, and the record says so.
- Tree size: time to a usable tree and the renderer's memory for a 50 MB XML file and a 50 MB JSON file on the owner's Mac. Pass mark: under 3 seconds and under 1 GB [Guess, both]. If memory goes over, the cap comes down.
- Binary view: a 4 GB file, made sparse (`fsutil sparse setflag` on Windows), opens and shows its first rows in under 1 second, scrolling to the end and back keeps the renderer under 300 MB [Guess], and a search to the end of it can be cancelled within 1 second. Record how long other IPC waits during the search. If a runner cannot make the file in 30 seconds, that OS uses 1 GB and the 4 GB checks run on Linux.

Streams, each in its own worktree from `milestone/m5.16`:

- S1 binary view and main (`packages/viewers` both sides, `packages/files`, `packages/contracts`, `packages/workspace`, `packages/editor-code`): the `viewer:bytes:read` and search channels, `looksBinary` in `file:stat` and the `binary` reason in `file:read`, the binary view in place of a refusal in `openFile`, the file tree's `FileTooLargeError` path and the code tab's Open in binary view offer, the binary tab. The read channel and the grant checks are security-sensitive, so it runs on the most capable model (section 8).
- S2 tree view (`packages/viewers` renderer side, `packages/editor-code`): the worker, both parsers, the tree tab and its handlers, the Tree button, Go to source, Format document for JSON, the user guide section and screenshot scenes.

Acceptance: the spike's XML fixtures pass in the packaged app on every OS; an XML file and a JSON file open in the code editor by default and Tree opens their tree in a split that shows a saved change within one second [Guess]; a JSON number `12345678901234567890` shows as written, a repeated key is flagged, a `.jsonc` file with comments opens, and a `.json` file with a comment lists it as an error; a file that is not well formed lists its errors and Go to source reaches each line; Format document changes only whitespace in a JSON file with comments; a 60 MB JSON file opens in the code editor and the tree says it is too large; a PNG renamed to `.txt`, a file with a NUL byte in its first 8 KB, a 600 MB text file, a 70 MB PNG and a 300 MB PDF each open in the binary view with the reason in the status bar, from Open file, the file tree and a restored tab; a 4 GB file opens, Go to offset and dragging the scroll bar to the end both reach its last row, and hex and UTF-16 text searches find a pattern placed across a 1 MB chunk edge; `viewer:bytes:read` and the search channel refuse a path outside the grants, a link that leads outside them, a directory, a named pipe, a negative offset and a length over 1 MB; closing a tab ends its search; the binary tab offers no edit, Save or Save as, Save all skips it, and the code that reads files for it opens them read-only; a file truncated while open shows the Reload bar and no error; tree and binary tabs come back after a restart at their position and move between windows; axe finds no failures and every action works from the keyboard; the license check passes with `jsonc-parser`.

### M5.8: AI assistant (v0.8.x)

Design in section 4, "AI assistant" ([record 0028](decisions/0028-ai-assistant.md)). It runs after M5.10, M5.11, M5.16, M5.15, M5.14 and M5.12 ([record 0032](decisions/0032-workbench-links-and-it-tools.md), [record 0033](decisions/0033-tree-and-binary-views.md), [record 0037](decisions/0037-milestone-order-after-m5.16.md)). Its acceptance also checks that an AI suggestion goes only to the focused tab of a group from M5.14. Like M5.6 and M5.7 it needs no signing, so it runs while M5 waits on the owner's accounts. Version 0.9 stays reserved for M5's signed release candidate. If the accounts arrive first, M5 goes ahead and this milestone ships after 1.0 as v1.1, with M6 moving to v1.2.

Opens with a spike of four to five days, each part with a pass mark:

- Inline completion latency, measured from the end of the typing pause to the first ghost character over 200 completions in a 1,000-line TypeScript file, with a warm model and the first request left out. With Ollama and a coder model of about 1.5 billion parameters on the owner's Apple Silicon Mac with 16 GB (the chip is recorded with the result): p50 under 500 ms and p95 under 1,000 ms. With one cloud provider and a fast model: p50 under 1,000 ms and p95 under 2,500 ms on the owner's network [Guess, both]. Windows and Linux numbers are recorded but do not gate. Keystroke latency stays inside the 15% gate.
- Streaming through `net` in a utility process: server-sent events from a cloud provider and NDJSON from Ollama arrive chunk by chunk, not buffered until the end. The `ai` session's `webRequest` events see requests made from the utility process, since the AI-off acceptance test depends on them.
- Redaction on a corpus of files, terminal scrollback (with tokens wrapped across rows) and API responses, seeded with vault values and with public secret-scanner test fixtures: 100% of vault values removed in raw, percent-encoded and base64 form (inside longer base64 strings too), zero `.env` secret values sent, every private key body masked, and at least 95% of the fixture tokens caught. On 50,000 lines of ordinary code, under 1% of lines lose text to a false match [Guess].
- Cancel: the next keystroke aborts the request within 50 ms (the socket closes on HTTP/1.1, the stream resets on HTTP/2), no stale ghost text is ever shown, and Ollama stops generating once the client goes away [Likely]. Turning AI off leaves no open connection on the `ai` session.
- OSC 133 marks through a local shell on each OS (ConPTY included), through SSH and inside a terminal multiplexer, with the bash, zsh, fish and PowerShell snippets.
- Whether the Milkdown editor can show ghost text as a ProseMirror decoration without breaking IME composition. Fallback: inline completion in the code editor and Markdown source mode only, with rewrite and summarize in both.

Streams, each in its own worktree from `milestone/m5.8`:

- S1 ai-host and adapters (`packages/ai`, host and shared): the process, the three adapters, the stream readers, the presets, the mock provider server.
- S2 main (`packages/ai`, main): settings enforcement, vault keys bound to origins, the never-read check, consent tokens, redaction and placeholder restore, prompt templates, budgets, the request log, the `ai:*` IPC and the `context.ai` contract. Security-sensitive, so it runs on the most capable model (section 8).
- S3 editors (`packages/editor-code`, `packages/editor-md`): inline completion, rewrite with preset and custom instructions, summarize, explain selected code, the diff preview, the result panel.
- S4 terminals (`packages/terminal`, `packages/ssh`): the OSC 133 handler and snippets, inline command completion, the command suggestion box, explain last error, suggestion cleaning and the insert rules.
- S5 settings and API client (Settings tab, `packages/apiclient`): the AI assistant section, the preview dialog, draft a request from a spec, explain a response, the transport and token-scan subpath exports, command palette entries, the user guide section and the Privacy change.

Acceptance:

- A secret never leaves the machine: with a seeded vault and seeded tokens in an open file, a `.env` file, a file opened over SFTP, terminal scrollback (local and SSH) and an API response, every feature runs against the mock provider, and none of the seeded values appears in any form in the bytes it recorded. Seeded secrets placed across each feature's size limit are not sent in part.
- With AI turned off, no AI network traffic happens: a scripted session runs every editor, terminal and API client action, the mock provider records zero connections, ai-host is not running, and the `ai` session reports no requests. Turning AI off during a stream stops it within one second, leaves no open connection, and later actions send nothing. A feature switched off sends nothing while the others work.
- No feature works until a provider is chosen: with AI on and no provider, every AI command shows the provider prompt and the mock provider records nothing.
- A suggested command never runs without a keypress: accepting a terminal suggestion leaves it at the prompt, and the pty receives no carriage return or line feed until the user presses Enter. A suggestion with a line break, a tab or an escape sequence cannot be inserted as is. Insert is not offered on the alternate screen or without prompt marks.
- The first request of each feature to a new provider shows the preview, and Cancel sends nothing. A changed base URL asks again. Forged `ai:*` IPC from a window, including a reused or mismatched consent token, sends nothing. The end-to-end test switch that confirms dialogs cannot grant AI consent in a packaged build.
- A rewrite of text that holds a vault value writes the original value back on Accept, never a placeholder.
- A provider that answers with a redirect gets an error, and the redirect target receives nothing.
- With the vault locked, a cloud provider is refused and a loopback provider works.
- A remote image in model output is never fetched.
- The next keystroke cancels an inline completion and the mock provider sees the request aborted.
- The budget counts cancelled requests and providers that report no usage, survives a restart, and stops requests at the limit.
- A local provider works with the network turned off, and a cloud provider fails fast with a clear message.
- The provider key is not on disk in plain text, never reaches a renderer, and never appears in the request log or an error message.

### M5.12: RDP viewer (v0.8.x)

Design in section 4, "RDP viewer" ([record 0032](decisions/0032-workbench-links-and-it-tools.md)). It runs after M5.14 and before M5.8 ([record 0037](decisions/0037-milestone-order-after-m5.16.md)). While GitHub Actions is blocked, the spike's marks for all six CI runners are met only on the runners we can reach, and no release with the RDP viewer ships until CI passes on all six. The milestone opens with a spike of five days, which may run earlier in its own worktree, each part with a pass mark:

- Design (a), the protocol crates as WebAssembly in rdp-host: builds once from a Rust wrapper we write, with the Rust toolchain added to CI, and runs on all six CI runners. Design (b), if (a) fails: builds on all six CI runners as a Node-API module (napi-rs), including the macOS universal build. Design (c) only if both fail, with proof that the password never reaches the renderer.
- A Rust license check (cargo-deny) passes on every crate the chosen design pulls in, including the sign-in library, and `NOTICE` lists them.
- Signs in with Network Level Authentication to the owner's Windows 11 machine and to a test RDP server in CI that supports it (IronRDP's own server crate or a container, chosen in the spike). Connects to xrdp over TLS without Network Level Authentication.
- Shows 1920 by 1080 at a usable rate: at least 15 frames a second while a window moves on a wired local network [Guess as a pass mark].
- The certificate check and the SSH tunnel option work in the chosen design.

If no design passes, the milestone stops and the owner decides. Then: `packages/rdp`, rdp-host, vault entries for RDP sign-in, the scanner link and `rdp://` addresses, command palette entries, a user guide section.

Acceptance: sign in with Network Level Authentication to the CI test server with the right password, and get a sign-in error with a wrong one; a server without Network Level Authentication gets no saved password until the user confirms; the password is not on disk in plain text and never reaches a renderer (checked by scanning every IPC and MessagePort message sent to the renderer for a seeded password); a changed server certificate is blocked, and replacing it asks for the password again; clipboard stays off until switched on; a crash in rdp-host leaves SSH and transfer tabs connected; the tab moves between windows and restores as a placeholder; the license checks pass. The release checklist adds a manual sign-in to Windows 11 from each OS.

### M5.13: Telnet and serial console (v0.8.x)

Design in section 4, "Telnet and serial console" ([record 0032](decisions/0032-workbench-links-and-it-tools.md)). It runs after M5.8 ([record 0037](decisions/0037-milestone-order-after-m5.16.md)). Its acceptance also checks that keys typed into a group from M5.14 reach a Telnet tab and a serial tab. `serialport` is a native module, so its first commit builds and loads it on every target, as M0 did for node-pty. That commit confirms a prebuild or a source build for `windows-11-arm` [Guess that one is missing], and adds the module to `asarUnpack`, the per-OS `files` filters and `x64ArchFiles`. Each stream ships in its own 0.8.x release when its acceptance passes.

Streams, each in its own worktree from `milestone/m5.13`:

- S1 Telnet (`packages/terminal`): the tab, option handling, the warning, the SSH tunnel option, the scanner link and `telnet://` addresses.
- S2 serial (`packages/serial`, `apps/desktop`): serial-host, the tab, port list, settings, break and hex view, packaging.

Acceptance: a Telnet session to a container on Linux and an in-process stub elsewhere shows the warning every time and refuses unknown options; a stub that floods option requests gets a bounded number of replies; byte 255 survives a round trip; on Linux a serial tab talks to a socat pair, accepts each speed setting without error, shows a clear state when the pair goes away, and reconnects; on macOS and Windows runners the native module loads in the packaged app and lists ports, and the tab is tested on `serialport`'s mock binding; a restored serial tab opens no port until Reconnect. The release checklist adds a USB serial adapter check on each OS.

### M5.14: Typing into several tabs and snippets (v0.8.x)

Design in section 4, "Typing into several tabs and snippets" ([record 0032](decisions/0032-workbench-links-and-it-tools.md)). No new dependency. One branch: `packages/terminal`, `packages/workspace` and the shared token check. It runs after M5.15 and before M5.12, so its groups hold local and SSH tabs, and the AI check moves to M5.8 ([record 0037](decisions/0037-milestone-order-after-m5.16.md)).

Acceptance: keys typed in a group of three tabs reach all three terminals once each, and a tab outside the group gets nothing; a paste into a group with one tab in bracketed paste mode and one not sends each the right bytes; a multi-line paste into a group asks once and lists the tabs; a tab moved to another window gets nothing; a group is gone after a restart; a vault action inserts only into the focused tab; a snippet without Run never sends a line ending; a two-line snippet without Run shows the multi-line warning; a Run snippet sent to a group asks first; an imported snippet marked Run arrives with Run off; a snippet holding an escape sequence inserts without it; a snippet holding a test token gets a warning; no variable value is on disk after use.

### M5.15: Portable Windows build (v0.8.x)

Design in section 4, "Portable Windows build" ([record 0032](decisions/0032-workbench-links-and-it-tools.md)). Small, one branch: `apps/desktop` and the electron-builder config. It depends on no other milestone and runs first after M5.16 ([record 0037](decisions/0037-milestone-order-after-m5.16.md)). While GitHub Actions is blocked, the Windows check runs on the owner's Windows virtual machine over SSH.

Acceptance: on a Windows CI runner the portable zip starts, creates nothing under the profile's AppData folders, and adds no file type, uninstall entry or protocol handler to the registry (a before and after comparison of those folders and of `HKCU\Software\Classes` and the uninstall key); the check lists anything still written to the system temp folder [Guess that this catches everything]; the installer does not contain the marker; in portable mode `safeStorage` is never called (unit test with a spy) and no file under `data` holds a blob encrypted by the OS key; a secret cannot be saved until the master-password vault is set up; copied to a second folder and started again, it opens the same tabs and unlocks the same vault with the password; a read-only folder gives the message and the app quits. The release checklist opens the folder on a second PC.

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
| Linux | AppImage, .deb, .rpm, Flatpak | x64 and arm64 built and uploaded in `release.yml`; Flatpak x64 only |

Native modules are built natively on each runner architecture. The macOS universal app merges the x64 and arm64 builds. node-pty on Windows needs Spectre-mitigated build libraries and requires Windows 10 1809 or later [Verified by review], which a Windows 11 target meets.

## 7. Testing

- Vitest per package: config and known_hosts parsers, ping and ARP output per OS, import formats, vault, scheduler, state migrations.
- Playwright driving the packaged app on every OS, with axe accessibility checks and keyboard-only flows.
- CI runners, all free for public repos [Verified by review]: macOS arm64, `macos-15-intel`, Windows x64, `windows-11-arm`, Ubuntu x64, `ubuntu-24.04-arm`.
- Linux runners use Docker: OpenSSH with a jump host, vsftpd with TLS, pure-ftpd, LibreSpeed, and a container network for the scanner. macOS and Windows runners cannot run these containers [Likely], so they use in-process test servers (ssh2's own server class and a Node FTP server).
- From M5.6 and M5.7: a VNC server container on Linux runners and an in-process VNC protocol stub on macOS and Windows; a mock HTTP and HTTPS server with a self-signed certificate, redirects and slow responses.
- From M5.8: a mock AI provider server that speaks the OpenAI-compatible, Anthropic and Ollama wire formats, can be slow, redirect or fail, and records every byte it receives.
- From M5.9: PDF and HTML fixtures we create ourselves, including hostile ones (scripts, launch actions, remote loads, paths that leave the folder), and the mock HTTP server to count requests the HTML preview makes.
- From M5.10 to M5.15: the hostile address table; a DNS server container with a zone file holding every record type; TLS fixtures (expired, wrong name, a test root); recorded ping and traceroute output from each OS, Windows in two languages; a test RDP server with Network Level Authentication and an xrdp container; a Telnet server container and a hostile Telnet stub; a socat serial pair on Linux runners and `serialport`'s mock binding elsewhere; the Windows portable folder and registry check.
- From M5.16: hostile XML fixtures (entity expansion, external entities and DTDs, XInclude), JSON fixtures with large numbers, repeated keys and comments, and a 4 GB sparse file made during the test run, never committed.
- Secrets test after every scripted session.
- Performance: fail a build if cold start or keystroke latency regresses more than 15% against a rolling baseline. Absolute timings on shared runners are too noisy to gate on.

### User guide screenshots

A standalone Playwright docs suite (`apps/desktop/e2e/docs/playwright.config.ts`) introduced alongside [record 0024](decisions/0024-vnc-viewer-api-client-screenshots.md).

- `pnpm docs:screenshots` drives the built app with Playwright through one scene per user guide section: tabs and splits, tab menu, New menu, command palette, Markdown, code, image viewer, PDF viewer, HTML preview, tree view, binary view, terminal, SSH host key prompt, SFTP sidebar, transfer, VNC viewer, speed dashboard and history, scanner, network tools, API client, Connect to, settings and themes, and vault. Dialogs and panels are captured as element crops.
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
| A pdf.js or Chromium flaw lets a hostile PDF or HTML file run code | Code runs in a sandboxed renderer that can call the app's IPC | pdf.js scripting and eval off, a current pinned version, HTML preview with scripts off in a sandboxed frame on its own scheme, hostile fixtures in CI, and pdf.js updates watched like Electron's |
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
| Prompt injection from file, terminal or spec content | Planted text makes the model suggest a harmful command, insert a reference to a stored secret, or give a misleading explanation | The model only writes text the user must accept. Commands insert without a line ending, one line only, cleaned, flagged when risky, and only at a known prompt. `{{` escaped in API drafts and the M5.7 secret origin check still applies. No tool calling. No AI in security prompts |
| Secret leakage to an AI provider | Passwords, keys or tokens sent to a third party | Vault values, token patterns, private key blocks and secret-named config values redacted in main before the preview and before trimming. Files such as `.env` and SSH keys never read. Non-loopback providers refused while the vault is locked. Preview on first use. Acceptance test on the bytes a mock provider received |
| AI cost overruns | A surprise bill from a cloud provider, mostly from inline completion | No default provider. Inline completion off until switched on. Output caps. Separate daily token budgets with a notice at 80%, counted from estimates when usage is missing. No retries for inline completion |
| Flaky or slow local model servers | Ghost text lags, features fail, users blame the app | 3 second drop for inline completion, cancel on the next keystroke, errors that name the server URL, Test connection in Settings, latency pass marks in the spike |
| RDP library not ready, or only its web client works | M5.12 slips, or the rule that secrets stay out of renderers would have to bend | Spike with pass marks first, designs that keep the password in rdp-host tried first, the milestone stops for the owner if none passes |
| Address parsing | A crafted address reaches the wrong host or a saved password | Our own strict parser, the saved-session match done in main, no addresses opened from untrusted content or launch arguments, a hostile input table in tests |
| Keys typed into the wrong machines | A command meant for one host runs on several | Groups shown with a band and label on every member, one window only, no group survives a restart, one paste warning that lists the tabs, Run snippets ask first and list the tabs |
| Telnet sends passwords in plain text | Device passwords readable on the network | Warning on every connection, an SSH tunnel option, Telnet passwords never saved |
| Serial native module breaks on one target | Blocked release | Built and loaded on every target from its first commit, its own utility process, left out of Flatpak |
| Portable build leaves data on the host PC | Personal data on a shared machine | User data, logs, crash dumps and temporary files beside the exe, master-password vault required, an AppData and registry check in CI |
| Hostile XML or very large files | Entity expansion fills memory, an external entity reads a local file or reaches a server, or a huge file freezes the window | Parsing in a sandboxed renderer worker, no external entities and no expansion, size and node caps on the tree, binary view reads in ranges of at most 1 MB, hostile fixtures in CI |
| License of an AI SDK | GPL or AGPL code, or a dependency that bypasses the app's transport | No vendor SDK: plain HTTPS through the existing transport and our own stream readers, so M5.8 adds no runtime dependency. The license check stays as it is |
