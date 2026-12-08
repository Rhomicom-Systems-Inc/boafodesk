# Spike: updates for unsigned builds (M0)

Pass mark (plan section 5, M0): on Windows and Linux AppImage an unsigned build updates itself to the next one. On macOS the app detects the new release and opens its download page.

## Results

| Platform | What is tested | Result |
| --- | --- | --- |
| macOS arm64 | Packaged, unsigned 0.0.1 finds 0.0.2, shows the notice, opens the GitHub release page, never downloads | PASS (local, 2026-12-07) |
| macOS | Updates turned off in settings: no network request | PASS (local, 2026-12-07) |
| Windows x64 (NSIS) | Unsigned 0.0.1 downloads 0.0.2, installs on restart, comes back as 0.0.2 | PASS (CI run 47788770031, 2026-12-07) |
| Linux x64 (AppImage) | Same as Windows | PASS (CI run 47794782366, 2026-12-07) |
| Linux .deb and .rpm | Notify only, like macOS | Unit tests only |

The first CI runs needed two fixes to the test setup: the Linux spike build now sets `executableName`, and the Windows check accepts the four-part version Windows reports (0.0.2.0). The AppImage test also timed out after "Restart to update", though the update worked: 0.0.1 exited and 0.0.2 started. The old AppImage's FUSE mount helper outlives the app and keeps its output pipes open, and Playwright's `close` event waits for those pipes. The test now waits for the process `exit` event. The unit tests cover the policy on every platform.

## How the updater behaves

Code: `apps/desktop/src/main/updater.ts`, banner: `apps/desktop/src/renderer/src/UpdateNotice.tsx`.

- Feed: GitHub Releases for `Rhomicom-Systems-Inc/boafodesk`, over https, set by the `publish` section of `electron-builder.yml`. electron-builder writes it into `app-update.yml` inside the package.
- Checks: 10 seconds after the first window shows, then every 6 hours, and when a renderer calls `updater:check`.
- Windows (NSIS) and Linux AppImage: download in the background, then status `ready`. The update installs when the app quits, or at once when the user clicks "Restart to update". electron-updater checks the download against the SHA-512 hash in `latest.yml` or `latest-linux.yml`.
- macOS, .deb and .rpm (Linux without `APPIMAGE` set): never download or install. Status `available` carries `downloadUrl`, the release page `https://github.com/Rhomicom-Systems-Inc/boafodesk/releases/tag/v<version>`. `updater:openDownload` opens it with `shell.openExternal`, only if it is https on `github.com`.
- Off when the app is not packaged, or when `updates.enabled` is `false` in `<userData>/settings.json` (default `true`). The setting is registered as `updates.enabled`. The settings store should replace `readUpdatesEnabled` when it lands.
- `allowPrerelease` and `allowDowngrade` are off. Errors are logged and become status `error` with a one-line message. The banner shows errors only after a check the user asked for (`requestUpdateCheck()`).

## Proven locally on macOS

Packaging config for the spike: `apps/desktop/e2e/updater/electron-builder.updater.yml`. It uses a `generic` provider at `http://127.0.0.1:8765/` and skips signing. Plain http is only for this local server. Production uses the github provider over https.

Steps, from `apps/desktop`:

```
pnpm build
node e2e/updater/build.mjs 0.0.1
pnpm exec playwright test --config e2e/updater/playwright.config.ts mac-notify.spec.ts
```

`build.mjs` writes `release/updater-spike/0.0.1/mac-arm64/Boafodesk.app` (about 50 seconds). The test (`e2e/updater/mac-notify.spec.ts`):

1. Writes a `latest-mac.yml` for 0.0.2 (with a placeholder zip and its real SHA-512) to a temp folder and serves it on 127.0.0.1:8765, logging every request.
2. Launches the packaged 0.0.1 with Playwright and a fresh `--user-data-dir`.
3. Waits for the startup check: the banner reaches `available` and reads "Version 0.0.2 is available." The server saw `/latest-mac.yml`.
4. Calls `updater:check` from the renderer and gets `{ state: 'available', version: '0.0.2', downloadUrl: 'https://github.com/Rhomicom-Systems-Inc/boafodesk/releases/tag/v0.0.2' }`.
5. Replaces `shell.openExternal` in the main process from the test (Playwright `app.evaluate`), so no browser opens and no test hook ships in the app. Focuses the Download button, presses Enter, and checks that `openExternal` got exactly that URL.
6. Checks `updater:install` is refused and the server never received a request for a `.zip`.
7. A second run with `{"updates.enabled": false}` in `settings.json`: `updater:check` returns `idle`, the banner stays hidden for 12 seconds, and the server gets no request.

Run on 2026-12-07, macOS 15 (Darwin 24.6) arm64, Electron 45.6.1: 2 passed in 24 seconds.

## Only CI can prove: Windows and AppImage

Workflow: `.github/workflows/updater-spike.yml`, `workflow_dispatch` only, on `windows-latest` and `ubuntu-latest`. Each job:

1. `pnpm install --frozen-lockfile` and `pnpm build`.
2. On Linux, installs `libfuse2t64` and `xvfb` and allows unprivileged user namespaces, which the Chromium sandbox needs on Ubuntu 24.04.
3. `node e2e/updater/build.mjs 0.0.1` and `node e2e/updater/build.mjs 0.0.2`. Both point at `http://127.0.0.1:8765/`.
4. Runs `e2e/updater/inplace.spec.ts`, which:
   - serves `release/updater-spike/0.0.2/` (the real `latest.yml` or `latest-linux.yml` and installer) on 127.0.0.1:8765,
   - installs 0.0.1: on Windows the NSIS installer runs with `/S /D=<temp>\app`, on Linux the AppImage is copied to `<temp>/Boafodesk.AppImage` (no version in the name, so the updater replaces that same file),
   - launches 0.0.1, waits up to 3 minutes for the banner to reach `ready`, and clicks "Restart to update",
   - on Windows, polls the installed exe's ProductVersion until it reads 0.0.2,
   - stops the copy the updater relaunched (it holds the single-instance lock), launches the app again and checks `app:info` reports 0.0.2 and a new check returns `none`.

To run it: Actions, "Updater spike", Run workflow. On failure the job uploads `test-results/` and the update metadata.

## Risks

- Unsigned Windows updates: the SHA-512 check proves the file matches the release metadata, not who built it. Anyone who can publish a release on the repo can ship an update. Until M5, release publishing must stay limited to the owner.
- SmartScreen: the first install of an unsigned build shows "Windows protected your PC". SmartScreen keys on the Mark of the Web that browsers add to downloads. electron-updater downloads with its own HTTP client, so the update installer should carry no such mark and run without the prompt [Likely]. Not tested: GitHub runners do not apply SmartScreen, so the CI run cannot show it either.
- Per-user NSIS installs only: a per-machine install would need elevation on every update.
- macOS keychain prompts: ad-hoc signatures change with every build, so after a user installs a new version by hand macOS may ask again for keychain access to saved secrets [Likely]. The install guide must explain this. It goes away with signing in M5.
- macOS Gatekeeper: each manually downloaded version is quarantined again, so the user may have to approve it in System Settings after every update.
- AppImage needs FUSE 2 on the user's system (`libfuse2` or `libfuse2t64`) and write access to the folder holding the AppImage.
- After an AppImage update, the old version's FUSE mount helper keeps running, with the replaced file still mounted, until the new version exits. A likely cause is that the relaunched process inherits the helper's keep-alive pipe from the old one [Likely]. It holds no window and no lock, so users should not notice it.
- The relaunched AppImage starts without the old process's command-line arguments, for example a custom `--user-data-dir`.
- .deb and .rpm users get a notice and update through their package manager or by downloading the new package.
- electron-builder cannot read pnpm `catalog:` versions. The spike config sets `electronVersion` and overrides the `electron-updater` version in `extraMetadata`. The production `electron-builder.yml` needs the same.
- A window opened after a status change gets the current status on `did-finish-load`. If the renderer subscribes later than that, it misses it until the next change. A `updater:getStatus` invoke channel in the contracts would close that gap.
