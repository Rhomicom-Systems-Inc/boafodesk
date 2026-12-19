# Boafodesk

Boafodesk is an open-source desktop workbench for macOS, Windows 11 and Linux. It puts these tools in one window, each in its own tab:

- A Markdown editor that renders as you type and shows the raw syntax only where the cursor is.
- A code and text editor with multiple cursors, a command palette and project-wide search.
- Local terminals and SSH sessions.
- SFTP, FTP and FTPS file transfer, as a sidebar on SSH tabs and as a two-pane transfer tab.
- A VNC viewer for remote desktops that run a standard VNC server.
- An API client that sends HTTP requests and reads OpenAPI and Swagger descriptions.
- Viewers for images, PDF files and HTML pages.
- An IP scanner for the local network and network tools (ping, traceroute, DNS lookup, TCP port check, TLS certificate inspector and IPv4/IPv6 subnet calculator).
- An XML and JSON tree view and a read-only binary (hex and text) view for binary or multi-gigabyte files.
- A Connect to address box and links between tools, so a scanner host or SSH port forward opens straight into the matching tab.
- An internet speed test, with a dashboard that can serve as the home page.

<img src="docs/images/readme/dusk-glass.png" alt="The Boafodesk window in the translucent Dusk Glass theme, split in two: a Markdown README rendered on the left and a terminal in the sample project on the right, with code tabs and the project's files in the sidebar.">

Tabs come back after a restart. Six themes ship, three of them translucent glass themes.

The name comes from Akan, where "boafo" means helper.

## Status

Boafodesk is in testing before 1.0. Every tool listed above is in the current release, and installers for each platform are on the [Releases page](https://github.com/Rhomicom-Systems-Inc/boafodesk/releases/latest). Releases are unsigned until 1.0 (see [Releases](#releases) below).

## What's next

- A portable Windows build (no installer, all data kept beside the app).
- Typing into several terminal or SSH tabs at once, and a snippet library.
- An RDP viewer for Windows remote desktops.
- Signed builds for macOS (with Apple notarization) and Windows, leading to 1.0.
- An optional AI assistant in the editors, terminals and API client. It stays off until you turn it on and choose a provider: a cloud service with your own key, or a model running on your own machine or network.
- Telnet and serial console tabs.
- After 1.0, remote assistance on the local network: one copy of Boafodesk can view another copy and, with permission, control it, with no server in between.

The [development plan](docs/development-plan.md) has the details and the order of the work.

## Platforms

- macOS 12 and later, as a universal app for Intel and Apple silicon.
- Windows 11, for x64 and arm64.
- Linux, as AppImage, .deb and .rpm for x64 and arm64, and as Flatpak for x64.

## Building from source

You need Node 24 and pnpm 10.

```sh
pnpm install
pnpm dev        # start the app in development mode
pnpm test       # run the unit tests
pnpm lint       # run ESLint
pnpm typecheck  # run TypeScript checks
```

## Building installers

These commands build installers you can open with a double-click and copy them into `installers/v<version>/<os>/` at the top of the repository. The `installers/` folder is in `.gitignore`, so nothing there is committed. Each run also writes `installers/v<version>/SHA256SUMS` with a checksum for every file in that version folder.

```sh
pnpm installers:mac    # macOS: universal .dmg and .zip (Intel and Apple silicon)
pnpm installers:win    # Windows: x64 and arm64 setup .exe
pnpm installers:linux  # Linux: AppImage, .deb and .rpm
```

| Command            | Builds on                               | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `installers:mac`   | macOS only                              | The app is ad-hoc signed, not notarized. See [docs/install-unsigned.md](docs/install-unsigned.md) for the first launch.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `installers:win`   | macOS, Windows or Linux                 | Unsigned, so SmartScreen warns on first launch.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `installers:linux` | Linux, or macOS and Windows with Docker | On Linux it builds directly and needs `rpmbuild` for the .rpm (`sudo apt install rpm` on Debian and Ubuntu). Elsewhere it builds inside a `node` Linux container, because the terminal's native module (node-pty) has no prebuilt Linux binary and must be compiled on Linux. Docker builds the architecture of your machine. Add `x64` or `arm64` to choose: `pnpm installers:linux x64`. A build for the other architecture runs under emulation. On Apple silicon, `x64` under emulation fails: Electron's install step crashes with an illegal-instruction signal (SIGILL), so build x64 Linux packages on an x64 machine. |

To copy installers that are already in `apps/desktop/release` without building again, run `pnpm installers:collect`.

The installers are local builds for testing. Official releases are built by the Release workflow in GitHub Actions on each operating system.

## Releases

Releases before 1.0 are unsigned. macOS blocks the first launch, and Windows shows a SmartScreen warning. See [docs/install-unsigned.md](docs/install-unsigned.md) for what to do and how to check a download.

## Documentation

- [User guide](docs/user-guide.md): every feature, with shortcuts.
- [Import formats](docs/import-formats.md): supported session import formats and their rules.
- [Installing unsigned releases](docs/install-unsigned.md): first launch and checking a download.
- [Development plan](docs/development-plan.md): scope, architecture and milestones.
- [Contributing](CONTRIBUTING.md): setup, scripts, code layout, tests and the rules for changes.
- [Release checklist](docs/release-checklist.md): how maintainers build, sign and publish a release.
- [Security policy](SECURITY.md): how to report a vulnerability privately.

## License

Boafodesk is licensed under the Apache License 2.0. Copyright 2026 Rhomicom Systems Inc. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
