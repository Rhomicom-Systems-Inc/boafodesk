# Contributing to Boafodesk

Thank you for your interest. This guide covers setup, the scripts, how the code is laid out, the rules for changing shared types, tests, and the rules every contribution must follow.

## Setting up

You need:

- Node 24 (see `.nvmrc`) and pnpm 10. With Corepack, `corepack enable` picks the pnpm version from `package.json`.
- A C and C++ toolchain for the native modules: Xcode Command Line Tools on macOS, Visual Studio Build Tools on Windows, `python3 make g++` on Linux. On Linux, pnpm compiles the terminal's native module (node-pty), which has no prebuilt Linux binary.

```sh
pnpm install
pnpm dev
```

`pnpm dev` starts the app with hot reload for the renderer.

## Scripts

Run these from the repository root.

| Command                                                     | What it does                                                                                                                                            |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                                  | Starts the app in development mode                                                                                                                      |
| `pnpm build`                                                | Builds main, preload and renderer into `apps/desktop/out`                                                                                               |
| `pnpm test`                                                 | Runs every unit test once with Vitest                                                                                                                   |
| `pnpm test:watch`                                           | Runs unit tests in watch mode                                                                                                                           |
| `pnpm test:e2e`                                             | Runs the Playwright end-to-end tests against the built app                                                                                              |
| `pnpm visual:capture`                                       | Captures screenshots of all six themes into `output/visual-capture/` after a build                                                                      |
| `pnpm docs:screenshots`                                     | Regenerates the user guide screenshots under `docs/images/user-guide/` (run on macOS)                                                                   |
| `pnpm lint`                                                 | Runs ESLint                                                                                                                                             |
| `pnpm typecheck`                                            | Runs TypeScript in every package                                                                                                                        |
| `pnpm format`                                               | Formats every file with Prettier. `pnpm format:check` only checks                                                                                       |
| `pnpm license-check`                                        | Fails if a production dependency has a license outside the allowed list                                                                                 |
| `pnpm name-check`                                           | Fails if the app's old working name appears outside decision records                                                                                    |
| `pnpm package`                                              | Builds an unpacked or packaged app with electron-builder. Pass its flags after `--filter @boafodesk/desktop package`, for example `--dir --mac --arm64` |
| `pnpm package:mac`, `package:win`, `package:linux`          | Runs `electron-vite build`, stages licenses and packages for that OS                                                                                    |
| `pnpm installers:mac`, `installers:win`, `installers:linux` | Builds installers into `installers/v<version>/`, see the README                                                                                         |
| `pnpm installers:collect`                                   | Copies existing installers from `apps/desktop/release/` into `installers/v<version>/` and writes `SHA256SUMS`                                           |

To try a packaged build, run it with `--smoke-test`. It loads the native modules, prints a JSON line with `"ok":true`, and exits.

## How the code is laid out

```
apps/desktop/          Electron main process, preload, renderer shell and packaging
packages/contracts/    IPC channels, zod schemas, the tab-kind interface and shared types
packages/workspace/    tabs, splits, windows, menus, Connect to, links, session restore and hot exit
packages/editor-md/    Markdown editor and export
packages/editor-code/  code editor and its commands
packages/files/        file reading and writing, the file tree, recent files, reveal/copy path, binary detection, image assets
packages/search/       command palette, go to file, find in files
packages/terminal/     terminal tabs and the pty host process
packages/ssh/          SSH sessions, config and known_hosts parsing, port forwarding
packages/transfer/     SFTP, FTP and FTPS, the transfer queue, remote editing
packages/vault/        encrypted secrets, the master-password vault, session importers
packages/speed/        speed tests, scheduler, live throughput, history
packages/netscan/      IP scanner, Wake-on-LAN and network tools
packages/apiclient/    API client: spec reader, requests, collections, api-host and api-spec-host
packages/viewers/      image, PDF and HTML preview tabs, kd-preview: scheme, XML/JSON tree view and binary view
packages/vnc/          VNC viewer tab and remote-host connection bridge
packages/storage/      SQLite schema and migrations
packages/ui/           shared components, theme tokens, themes and translations
docs/                  plan, decision records and guides
scripts/               build, packaging and check scripts
```

Most feature packages expose a `register()` entry for main and one for the renderer. Through it the package adds its tab kinds, commands, settings, IPC handlers and translations without editing a shared registry file. Exceptions are `packages/contracts/` and `packages/ui/` (shared types and UI primitives, no `register()`) and `packages/storage/` (exports `initStorage` for main only).

The renderer is sandboxed and has no Node access. Everything that touches the file system, the network or native code runs in main or in a utility process, behind an IPC channel that main validates.

## Contracts first

`packages/contracts` defines every IPC channel, its request and response schemas, and the interfaces packages share. A change that crosses a process or a package starts there:

1. Change the contract in its own commit, with the schema and its types.
2. Then change the code on both sides.
3. Never pass data over IPC that a contract does not describe. Main validates every request with the channel's zod schema and checks which frame sent it.

Keep contract changes small and backward compatible within a release. Say in the pull request when one is not.

## Tests

- Unit tests use Vitest and sit next to the code they test: `foo.ts` and `foo.test.ts`.
- Add or update tests whenever you change behavior. A bug fix comes with a test that fails without it.
- End-to-end tests use Playwright and live in `apps/desktop/e2e`. Run them with `pnpm test:e2e`. They build the app first.
- Tests must not need the network, real credentials or a particular machine. Use fakes for the OS, the network and time.

Before you open a pull request, all of these must pass:

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm license-check
pnpm name-check
```

CI runs the same checks, plus the end-to-end tests, Scanner acceptance (Docker network), packaged builds with a smoke test on every OS, a signed hardened-runtime build on macOS, and a Flatpak build. You can run the Docker acceptance suites locally with `sh packages/netscan/acceptance/run.sh` (scanner and network tools) and `sh packages/vnc/acceptance/run.sh` (VNC).

## Branches and pull requests

Create a branch for each change. Start the name with one of these prefixes:

- `feature/` for new behavior.
- `fix/` for bug fixes.
- `chore/` for tooling and maintenance.
- `docs/` for documentation.

Use lowercase words separated by hyphens after the prefix, for example `fix/tab-restore-order`.

- Keep each pull request small and focused on one change.
- Describe what changed, why, and how you tested it.
- User-facing text goes through the translation files, not into components.

## Developer Certificate of Origin

Every commit must carry a `Signed-off-by` line. Add it with `git commit -s`. The line certifies that you wrote the change, or that you have the right to submit it under the project's license. The full text is at [developercertificate.org](https://developercertificate.org/).

## Licensing

Contributions are licensed under the Apache License 2.0.

Dependencies must use permissive licenses, such as MIT, BSD, ISC, Apache-2.0 or MPL-2.0. Do not add GPL or AGPL dependencies. `pnpm license-check` enforces this, and CI fails the build if it finds one. Versions of shared dependencies live in the pnpm catalog in `pnpm-workspace.yaml`. Explain why a new dependency is needed in the pull request.

## Original work

Do not submit code, text or assets copied from other applications. Write everything yourself, or use open-source libraries under their licenses. Do not decompile or inspect other applications to learn how they work.

## Translations

English strings live with each package (in `translations.ts` or, in newer packages, `strings.ts`, for example `packages/terminal/src/translations.ts` and `packages/netscan/src/strings.ts`) and in `packages/ui/src/locales/en.json` for the app shell. Add new user-facing text there rather than in components.

## Security

Never commit secrets, tokens or signing keys. Report vulnerabilities privately as [SECURITY.md](SECURITY.md) describes.

## Releases

Maintainers follow [docs/release-checklist.md](docs/release-checklist.md).
