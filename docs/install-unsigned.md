# Installing unsigned releases

Releases before 1.0 are unsigned. Your operating system shows a warning the first time you open the app. The warning does not mean the app contains malware. It means the operating system cannot confirm who built the app. Signed builds start with the 0.9 release candidate, ahead of 1.0.

Check each download against the SHA256SUMS file published with the release before you run it. See [Check the download](#check-the-download).

## macOS

macOS blocks the first launch.

1. Open the app. macOS blocks it.
2. Open System Settings, then Privacy & Security.
3. Find the message about Boafodesk and select Open Anyway.
4. Confirm. macOS opens the app, and later launches work normally.

Updates do not install by themselves on macOS. The app shows a notice with a download link. Download the new .dmg, then drag the app to Applications and follow the steps above.

After an update, macOS may ask again for access to the keychain. The app stores passwords in the keychain. Enter your password or choose Always Allow if you trust the release you downloaded. The prompt returns after each update until signing arrives.

## Windows

Windows SmartScreen shows the message "Windows protected your PC".

1. Select More info.
2. Select Run anyway.

Updates download and install automatically in place on Windows after this. Linux AppImage also updates in place, .deb and .rpm notify only, macOS downloads manually until signed, and Flatpak does not check.

## Linux

Linux does not show a signing warning.

- AppImage: make the file executable, then run it. AppImage checks for updates and installs them in place.

  ```sh
  chmod +x <file>.AppImage
  ./<file>.AppImage
  ```

- .deb (Debian and Ubuntu): install it with apt.

  ```sh
  sudo apt install ./<file>.deb
  ```

- .rpm (Fedora and openSUSE): install it with dnf or zypper.

  ```sh
  sudo dnf install ./<file>.rpm
  ```

- Flatpak (test build, not on Flathub yet): add the Flathub remote for the runtime, then install the bundle. Local terminals are not available in the Flatpak build. SSH tabs work.

  ```sh
  flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
  flatpak install --user --bundle ./<file>.flatpak
  ```

## Check the download

Each release includes a SHA256SUMS file. Compute the SHA-256 hash of the file you downloaded, then find the line with the same file name in SHA256SUMS. The two values must match exactly.

On macOS:

```sh
shasum -a 256 <file>
```

On Linux:

```sh
sha256sum <file>
```

On Windows, in PowerShell:

```powershell
Get-FileHash .\<file> -Algorithm SHA256
```

If the hashes do not match, do not run the file. Download it again from the release page. If it still does not match, report it under the steps in [SECURITY.md](../SECURITY.md).
