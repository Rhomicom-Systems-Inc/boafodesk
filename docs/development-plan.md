# Kentedesk development plan

Status: final draft for owner approval. Date: 2026-12-07. Builds on [decision record 0001](decisions/0001-product-decisions.md).

## 1. What we are building

Kentedesk is one open-source (Apache-2.0) desktop app for macOS, Windows 11 and Linux that combines:

- a Markdown editor that renders as you type and shows the raw syntax only where the cursor is,
- a code and plain-text editor with multiple cursors, a command palette and project-wide search,
- local terminals and SSH sessions,
- SFTP, FTP and FTPS file transfer, as a sidebar on SSH tabs and as a dual-pane transfer tab,
- an internet speed dashboard that doubles as the home page,
- an IP scanner.

Everything opens as a tab. All tabs come back after a restart.

## 2. Original work

Kentedesk is written from scratch. Every line of code is either ours or comes from an open-source library used under its license.

- No code, assets, styles or text are copied from any other application, and no application is decompiled or inspected internally.
- Dependencies must be under permissive licenses (MIT, BSD, ISC, Apache-2.0, MPL-2.0 used as a library). A CI license check fails the build on GPL or AGPL dependencies.
- Third-party code copied into the repo keeps its copyright header and is listed in `NOTICE`.
- Import formats for existing connection files (OpenSSH config, FileZilla, PuTTY, MobaXterm, Tabby) are documented from sample files we create ourselves. The other apps are named only to say which files we can import.
- Every commit carries a DCO sign-off (`git commit -s`), stating the author has the right to contribute it.

## 3. Open items

| Item | Needed by | Owner action |
|------|-----------|--------------|
| GitHub organization and empty `kentedesk` repo | Before the first push | Create both, push `main` |
| Apple Developer Program, organization account | Start of M5 | Enroll Rhomicom Systems Inc. ($99 a year). Apple needs a D-U-N-S number for the company, and enrollment can take weeks, so apply about a month before M5 |
| Windows code signing | Start of M5 | Rhomicom Systems Inc. is a US company, so Microsoft's Artifact Signing should be open to it (about $10 a month [Likely]; Microsoft checks the company's identity first). Fallback: an OV certificate in a cloud HSM, roughly $200 to $500 a year [Likely] |
| Signing secrets in GitHub Actions | M5 | Add them as repository secrets. Agents never see or handle them |
| Trademark search for "Kentedesk" | Before v1.0 | Search the USPTO and Ghana registers. The npm name, GitHub repo name and .com were free on 2026-12-07 [Verified] |
| IEEE OUI list redistribution terms | M5 | Confirm. Until then the app downloads the list on first use |

## 4. Architecture

### Process model

| Process | Runs | Why separate |
|---------|------|--------------|
| Main | Windows, menus, IPC routing, settings, session store, secrets (safeStorage is main-only [Likely]), updater, the hidden speed-test window | Owns everything that needs Electron's privileged APIs |
| Renderer (per window) | React UI, Milkdown, CodeMirror, xterm.js, charts | Sandboxed, no Node access |
| pty-host (utility process) | node-pty local shells | Native module, can hang on Windows ConPTY |
| remote-host (utility process) | ssh2 sessions, port forwards, SFTP, FTP/FTPS pool, transfer queue | Long-lived sockets, crypto load |
| net-host (utility process) | Throughput sampler, scheduler, IP scanner | Bursty network work |

Storage (better-sqlite3) starts in main and moves to its own utility process if profiling shows main blocking. If a utility process crashes, main restarts it and the affected tabs show a reconnect state. If a renderer crashes, main reloads the window from the last saved state.

Live state that must survive moving a tab between windows (pty sessions, SSH connections, unsaved buffers) lives in main or a utility process, not in the renderer.

### Windows and tabs

Tabs and splits use dockview. Each window is an independent BrowserWindow with its own dockview layout. Moving a tab to another window serializes its view state, hands it to main, and recreates it in the target window, reattaching to the live session by id. dockview's built-in popouts are not used: they are child windows of one layout and need a same-origin URL that `file:` pages cannot provide [Verified by review]. M0 includes a spike that proves this design.

Every tab kind (markdown, code, terminal, ssh, sftp-browser, transfer, dashboard, scanner, settings) implements one interface from `packages/contracts`: create, render, serialize, restore, dispose. Each package registers its kinds, commands, settings and translation namespace through its own `register()` entry, so no two agents edit a shared registry file. This interface is the future plugin seam (decision 34).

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
packages/storage/       SQLite schema and migrations
packages/ui/            shared components, theming, i18n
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

## 5. Milestones

M0 ships nothing to users. Every later milestone ends with a tagged release that installs and runs on all targets in section 6, with its acceptance checks passing in CI.

### Unsigned until M5

Releases v0.1 to v0.4 ship unsigned, to keep costs at zero until the product is ready for wider use. What that means for users:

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

### M5: IP scanner, signing and 1.0

- Scanner with every feature in section 4.
- Code signing and Apple notarization for macOS, code signing for Windows x64 and ARM64, with the secrets held in GitHub Actions.
- In-place auto-update on macOS, now that builds are signed.
- A signed 0.9 release candidate first, so the update to 1.0 is tested signed to signed.
- Linux packages: AppImage, .deb, .rpm, and a Flatpak without local terminals for Flathub.
- User guide, contributor guide, release checklist.

Acceptance: scan a Docker network in CI and find every container with correct open ports and names; install 0.9 on each OS, update to 1.0, and confirm settings and tabs survive.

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
- Secrets test after every scripted session.
- Performance: fail a build if cold start or keystroke latency regresses more than 15% against a rolling baseline. Absolute timings on shared runners are too noisy to gate on.

## 8. How we work

Kentedesk is built by the project owner and Claude (Anthropic's AI model, working through Claude Code). The owner sets direction and merges. Claude plans, writes, tests and reviews the code, and runs other AI agents for parallel work.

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
| Lead, contracts, security-sensitive code (IPC, vault, SSH host keys, updater), final reviews | The most capable model available |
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

One milestone per working session. Running all six in one session would leave the owner a review of the whole product at once. The lead stops at the end of each milestone with its PRs open.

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
