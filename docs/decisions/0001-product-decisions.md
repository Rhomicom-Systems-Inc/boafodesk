# Decision record 0001: product scope and technology

Date: 2026-12-07. Status: accepted.

## Product

Kentedesk is an open-source desktop app for macOS, Windows 11 and Linux. It combines a Markdown editor that renders as you type, a code editor, local and SSH terminals, SFTP/FTP/FTPS file transfer, an internet speed dashboard and an IP scanner. Everything opens as a tab, and tabs come back after a restart.

All code is our own or comes from open-source libraries used under their licenses. No code, assets or text are taken from other applications.

## Decisions

| # | Topic | Decision |
|---|-------|----------|
| 1 | Approach | Original app built from scratch on open-source libraries |
| 2 | Name | Kentedesk |
| 3 | License | Apache-2.0 |
| 4 | Repository and owner | Rhomicom Systems Inc. (rhomicom.com), a Ghanaian-owned company registered in the US. Standalone repo in its GitHub organization, not linked to Rhomicom ERP |
| 5 | Desktop shell | Electron + TypeScript |
| 6 | UI framework | React + TypeScript |
| 7 | Build tooling | pnpm, electron-vite, electron-builder |
| 8 | Markdown editing | Milkdown (ProseMirror) |
| 9 | Code and plain text | CodeMirror 6 |
| 10 | Markdown features in 1.0 | Inline live preview, source mode, outline and file tree, visual tables, KaTeX math, Mermaid diagrams, highlighted code blocks, image paste into an assets folder, HTML and PDF export, DOCX and EPUB export through pandoc when installed, word count, focus and typewriter modes, custom CSS themes |
| 11 | Code editing features in 1.0 | Multiple cursors and column selection, command palette, fuzzy go to file/symbol/line, find and replace across files with regex, split editor groups, syntax highlighting, project folders, hot exit, distraction-free mode |
| 12 | Terminals in 1.0 | Local shells (zsh, bash, PowerShell, WSL), SSH with password, key and agent, jump hosts and ProxyCommand, port forwarding, quick-connect bar, saved session tree, split terminals |
| 13 | File transfer protocols | SFTP, FTP, FTPS |
| 14 | File transfer UI | SFTP sidebar on SSH tabs and a dual-pane transfer tab |
| 15 | Secrets | OS-backed encryption, plus an optional master-password vault |
| 16 | Connection imports | OpenSSH config, FileZilla, PuTTY, MobaXterm and Tabby session files (interoperability only) |
| 17 | Remote files | Open in editor tabs, saving uploads back |
| 18 | Speed test providers | Cloudflare by default, M-Lab NDT7 and self-hosted LibreSpeed as options |
| 19 | Real-time view | Live traffic graph from OS counters, plus scheduled full tests |
| 20 | Test schedule | Every 60 minutes while the app is open, skipped on battery or metered networks, adjustable |
| 21 | Speed history | Local SQLite, one year, 24h/7d/30d/1y views, CSV export |
| 22 | Home page | Speed dashboard as the first tab, can be turned off |
| 23 | IP scanner | Ping sweep, names (reverse DNS, mDNS, NetBIOS), MAC and vendor, common, custom and full port scans, open in SSH/SFTP/browser, CSV export, Wake-on-LAN, saved scans with change tracking |
| 24 | Scanner access | No admin rights, local subnets by default, warning before public ranges, rate limited |
| 25 | Tabs | One tab strip for every kind, split groups, independent windows |
| 26 | Restore | Layout and window geometry, cursor and scroll, unsaved edits, local terminal folder and scrollback |
| 27 | Remote tabs on restart | Placeholders with Reconnect, auto-reconnect only by opt-in |
| 28 | Installers | macOS universal .dmg, Windows 11 x64 and ARM64, Linux AppImage, .deb, .rpm, Flatpak |
| 29 | Flathub build | Ships without local terminals. AppImage, .deb and .rpm are the full builds |
| 30 | Code signing | Deferred to M5 to avoid costs until the app is ready. Releases v0.1 to v0.4 are unsigned. Signing for macOS and Windows under Rhomicom Systems Inc. arrives in M5 |
| 31 | Updates | Automatic from GitHub Releases, can be turned off. On macOS, a download notice until builds are signed in M5 |
| 32 | Telemetry | None |
| 33 | Languages | English, translation-ready from day one |
| 34 | Plugin API | Not in 1.0. Internal module seams allow one later |
| 35 | Milestones | Foundation stage M0, then five releases (v0.1 to v1.0) |
| 36 | Testing | Vitest, Playwright on the packaged app, real SSH/FTP servers in CI, CI on all target platforms |
| 37 | Git workflow | Feature branches in worktrees, PRs to `main`, owner merges |
| 38 | Parallel work | One agent per independent module per milestone, combined on a throwaway integration branch for testing |
