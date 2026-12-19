# Release checklist

Steps for the person who cuts a Boafodesk release. Work through them in order and tick each one in the release pull request or issue.

Signing keys and passwords live only in GitHub Actions secrets. Never put them in the repository, in a local `.env` file that could be committed, or in a log.

## 1. Before the tag

- [ ] `main` is green in CI: the Check, End-to-end, Scanner acceptance (Docker network), Package, Hardened runtime signing and Flatpak jobs.
- [ ] Bump `version` in `apps/desktop/package.json`. That is the only place the version lives. The Release workflow fails if the tag does not match it.
- [ ] Commit the bump with `git commit -s` and merge it through a pull request.
- [ ] Write the release notes: new features, fixes, anything users must do. Do not name or compare with other apps.
- [ ] If the UI changed since the last release, run `pnpm docs:screenshots` on macOS, review the image diff in the pull request, and commit the new images. If window chrome changed, also re-capture `docs/images/readme/dusk-glass.png` on macOS so the translucent material shows the current layout. Read [user-guide.md](user-guide.md) for anything the screenshots now contradict.

## 2. Tag and let CI build

```sh
git tag v<version>
git push origin v<version>
```

The Release workflow (`.github/workflows/release.yml`) then:

1. Creates a draft GitHub release for the tag.
2. Builds installers on each runner and uploads them to the draft: macOS universal .dmg and .zip, Windows x64 and arm64 setup .exe, Linux x64 AppImage, .deb, .rpm and Flatpak, and Linux arm64 AppImage, .deb and .rpm. The Flatpak leg may fail without failing the run, so check its result before publishing.
3. Runs `--smoke-test` on each packaged app. The smoke test loads the native modules (SQLite and the terminal's pty) and exits.
4. Checks the Developer ID signature and notarization on macOS, when signing is on.
5. Computes SHA256SUMS over every installer, the Flatpak included, and uploads it.

The release stays a draft until someone publishes it by hand.

## 3. Signing secrets

Signing turns on only when its secrets are set. Without them the release builds exactly as before: ad-hoc signed on macOS, unsigned on Windows. On macOS the workflow needs all six secrets or none. A partial set fails the build, so a release is never half signed.

Add these under Settings, Secrets and variables, Actions in the GitHub repository:

| Secret | What it holds |
| --- | --- |
| `MAC_CSC_LINK` | The Developer ID Application certificate and its private key, exported from Keychain Access as a .p12 file, then base64 encoded on one line: `base64 -i cert.p12 \| tr -d '\n'` |
| `MAC_CSC_KEY_PASSWORD` | The password chosen when exporting the .p12 |
| `APPLE_API_KEY_P8` | The full text of the App Store Connect API key file (`AuthKey_<id>.p8`), including the BEGIN and END lines |
| `APPLE_API_KEY_ID` | The key ID shown next to that key in App Store Connect |
| `APPLE_API_ISSUER` | The issuer ID shown above the keys list in App Store Connect |
| `APPLE_TEAM_ID` | The 10-character Team ID of the Apple Developer account that owns the certificate |

Notes:

- Create the API key in App Store Connect under Users and Access, Integrations, App Store Connect API, with the Developer role. Download the .p8 once. Apple does not let you download it again.
- `APPLE_TEAM_ID` is also written into the packaged app. The app uses it to check its own signature before it turns on in-place updates (section 9).
- The workflow writes the .p8 text to a file in the runner's temporary folder and passes its path to electron-builder as `APPLE_API_KEY`. The runner deletes the folder when the job ends.
- electron-builder can also notarize with an Apple ID (`APPLE_ID` and `APPLE_APP_SPECIFIC_PASSWORD`). The config accepts that for local builds, but the Release workflow uses the API key only.

### macOS signing settings

When `CSC_LINK` (or `CSC_NAME`) is set, `apps/desktop/electron-builder.ts`:

- signs with the Developer ID certificate,
- turns on the hardened runtime with `build/entitlements.mac.hardened.plist`, which grants only `com.apple.security.cs.allow-jit`. The comments in that file explain why the other common keys are left out,
- notarizes when the API key or Apple ID credentials are present, and skips notarization otherwise.

CI checks the hardened runtime on every push with a throwaway self-signed certificate (the Hardened runtime signing job). That job needs no secrets. It adds `disable-library-validation`, which only a self-signed build needs, in a test-only entitlements file.

### Windows signing

Windows builds are unsigned for now. The hook point is `windowsSigning()` in `apps/desktop/electron-builder.ts`. Setting the `BOAFODESK_WIN_SIGNING` environment variable stops the build with an error until signing is wired, so nobody ships an unsigned build by mistake while believing it is signed.

To wire it, the owner first picks a signing service. Then:

- Azure Artifact Signing: create the signing account and certificate profile, give a service principal the signer role, and store its tenant ID, client ID and client secret as Actions secrets (`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`). In `windowsSigning()`, return `azureSignOptions` with the endpoint, account name and certificate profile name when those secrets are present.
- A certificate on a hardware token or cloud key store: return a custom `sign` hook from `windowsSigning()` that calls the vendor's signing tool, and add its credentials as secrets.

Either way, map the secrets in the release job's `env`, extend the "Decide whether to sign" step to require all of them or none on Windows, and set `BOAFODESK_WIN_SIGNING` when they are present. Sign both the x64 and arm64 installers. electron-builder signs the app executable and the installer.

## 4. Notarization

With the secrets set, electron-builder submits the macOS app to Apple's notary service and staples the ticket to the app before it builds the .dmg and .zip. A first submission can take an hour or more.

The workflow then runs on the built app:

```sh
codesign --verify --deep --strict --verbose=2 Boafodesk.app
codesign --display --verbose=2 Boafodesk.app   # TeamIdentifier must equal APPLE_TEAM_ID
spctl --assess --type execute --verbose=2 Boafodesk.app
xcrun stapler validate Boafodesk.app
```

If notarization fails, the log names the submission ID. Fetch Apple's report with `xcrun notarytool log <submission-id>` using the same API key, on a Mac you trust.

## 5. Smoke tests per OS

CI runs `--smoke-test` on every build. Before publishing, also install each artifact by hand.

- [ ] macOS (Apple silicon and Intel, the same universal .dmg): drag to Applications and open it. A signed build opens with no warning. An unsigned build needs the steps in [install-unsigned.md](install-unsigned.md).
- [ ] Windows x64 and arm64: run the setup .exe. A signed build shows the publisher name. An unsigned build shows the SmartScreen warning.
- [ ] Linux AppImage: `chmod +x` and run.
- [ ] Linux .deb: `sudo apt install ./<file>.deb`, then launch from the menu.
- [ ] Linux .rpm: `sudo dnf install ./<file>.rpm`, then launch from the menu.
- [ ] Flatpak: `flatpak install --user --bundle <file>.flatpak`, then `flatpak run com.rhomicom.boafodesk`. A terminal tab shows the "not available in the Flatpak build" message. An SSH tab connects.

On each OS, open a Markdown tab, a code tab, a terminal (not in the Flatpak), an SSH session, a transfer tab, a VNC viewer tab, an API spec tab, an API request tab, image/PDF/HTML viewers, an XML/JSON tree view, a binary view, the speed dashboard, a scanner tab and a Network tools tab, quit and relaunch, and check that the tabs come back.

## 6. SHA256SUMS

- [ ] The draft release has a SHA256SUMS file listing every .dmg, .zip, .exe, .AppImage, .deb, .rpm and .flatpak.
- [ ] Download two or three files and check them as [install-unsigned.md](install-unsigned.md) describes.

## 7. Manual checks

- [ ] The app reports the new version. Check Settings > About on any OS (and About Boafodesk in the app menu on macOS, or installed programs / package manager on Windows and Linux).
- [ ] An update check against the previous release reports the new version (section 9 covers the signed update test).
- [ ] Saved SSH passwords still unlock after the update.
- [ ] Opening files from the OS (from 0.8.5). macOS: open a .md file with Open With, Boafodesk, both with the app running and with it quit, and drop one on the Dock icon. The file opens as a tab, and the app is not the default for .md unless it was before. Linux .deb and .rpm: the app is listed under Open With for a .md and a .txt file. Windows: the per-user installer registers no file types. Check that double-clicking a .txt, .md and .json file still opens the same app as before installing.
- [ ] File menu shortcuts run once (from 0.8.5). On each OS press Ctrl/Cmd+O, Ctrl/Cmd+S and Ctrl/Cmd+W with focus in a Markdown tab, a code tab and a terminal: one dialog or action each time. On macOS, close every window and press Cmd+O: a window opens with the open dialog.
- [ ] The IP scanner finds devices on the local subnet. On macOS 15 and later, the Local Network prompt appears on the first scan.

### Moving from ad-hoc to Developer ID signing

The first signed release changes the app's code signature identity on macOS. Users upgrading from an ad-hoc signed build will see these prompts once:

- Keychain: macOS asks whether Boafodesk may use its saved encryption key. Users should choose Always Allow. Saved passwords stay readable after that.
- Local Network: macOS asks again for Local Network permission on the next scan or connection to a local address. Users should choose Allow.

Mention both in the release notes of the first signed release. After that, updates signed with the same Team ID keep both permissions.

## 8. Publish

- [ ] Review the generated notes in the draft and add your release notes.
- [ ] Publish the release. electron-updater only sees published releases, so users get the update from this moment.

## 9. Signed 0.9 release candidate, then 1.0

The first signed build is 0.9, a release candidate, so the update to 1.0 is tested from signed to signed.

1. Set all signing secrets (section 3).
2. Bump to `0.9.0-rc.1` (or the next RC number), tag and build. Publish it as a pre-release.
3. On each OS, install 0.9 from the release. Check the signature (macOS: `spctl --assess`, Windows: the file's Digital Signatures tab).
4. Use the app: open tabs of every kind, change settings, save an SSH password, save a scan.
5. Bump to `1.0.0`, tag and build. Publish it.
6. On each 0.9 install, restart the app and wait for the update notice. The first check runs shortly after startup. On macOS, Windows and Linux AppImage the update must download and install in place. On .deb and .rpm a notice appears.
7. After the restart, confirm the version is 1.0.0 and that settings, tabs, saved sessions, saved passwords and saved scans all survived.

## 10. Flathub (owner)

The CI Flatpak is a test artifact. Flathub builds apps from its own manifest, so publishing there is a separate step for the owner:

1. Read Flathub's submission requirements and app ID rules. The app ID is `com.rhomicom.boafodesk`, so Flathub will ask for proof of control of the `rhomicom.com` domain.
2. Write a Flathub manifest that builds Boafodesk from the tagged source with the `org.electronjs.Electron2.BaseApp` base, the same runtime version and the same permissions as `apps/desktop/electron-builder.ts` (`flatpak.finishArgs`). Flathub builds offline, so every npm package must be listed as a source. Flathub's node generator tool produces that list from the lockfile.
3. Add AppStream metadata (`com.rhomicom.boafodesk.metainfo.xml`) with the description, screenshots, license (Apache-2.0) and release notes, and a desktop file.
4. Open a pull request against Flathub's new-submissions repository and answer the reviewers. Expect questions about `--filesystem=home`, which the app uses for `~/.ssh` and project folders.
5. After acceptance, each Boafodesk release needs a pull request to the Flathub app repository that bumps the tag and the source list.

Flatpak users then update through `flatpak update`. The app's own updater stays off inside Flatpak.
