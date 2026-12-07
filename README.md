# Kentedesk

Kentedesk is an open-source desktop app for macOS, Windows 11 and Linux. It puts these tools in one window, each as a tab:

- A Markdown editor that renders as you type and shows the raw syntax only where the cursor is.
- A code and text editor with multiple cursors, a command palette and project-wide search.
- Local terminals and SSH sessions.
- SFTP, FTP and FTPS file transfer.
- An internet speed dashboard that can serve as the home page.
- An IP scanner for the local network.

All tabs come back after a restart.

## Status

Kentedesk is pre-release. The project is at milestone M0, which builds the foundation. Nothing is ready to install yet.

## Planned platforms

- macOS 12 and later, as a universal app for Intel and Apple silicon.
- Windows 11, for x64 and arm64.
- Linux, as AppImage, .deb, .rpm and Flatpak, for x64. arm64 follows once it is stable.

## Building from source

You need Node 24 and pnpm 10.

```sh
pnpm install
pnpm dev        # start the app in development mode
pnpm test       # run the unit tests
pnpm lint       # run ESLint
pnpm typecheck  # run TypeScript checks
```

## Releases

Releases before 1.0 are unsigned. macOS blocks the first launch, and Windows shows a SmartScreen warning. See [docs/install-unsigned.md](docs/install-unsigned.md) for what to do and how to check a download.

## Documentation

- [Development plan](docs/development-plan.md): scope, architecture and milestones.
- [Contributing](CONTRIBUTING.md): how to set up, branch and send changes.
- [Security policy](SECURITY.md): how to report a vulnerability privately.

## License

Kentedesk is licensed under the Apache License 2.0. Copyright 2026 Rhomicom Systems Inc. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
