# Import formats

Boafodesk can import saved sessions from four other apps: FileZilla, PuTTY, MobaXterm and Tabby. The formats below are described from sample files we wrote by hand (in `packages/vault/src/import/fixtures/`). Where a detail comes from general knowledge of the format and was not checked against a real install, it is marked [Likely].

Run "Import sessions from another app..." from the command palette, or press "Import from other apps" in the SSH sessions sidebar, on the New SSH session page or on the transfer tab's start screen. Boafodesk looks in the default places below and lists what it finds. You can also pick a file.

## Common rules

- SSH and SFTP sessions become SSH profiles. FTP and FTPS sessions become transfer sites.
- Files larger than 10 MB are refused (individual PuTTY session files are capped at 256 KB, with a 10 MB cap for the folder total). At most 10,000 entries are read from one file. Fields we do not know are ignored.
- An entry is skipped as "already exists" when a saved profile or site (or an earlier entry in the same import) has the same kind, host, port and user name. Host names are compared without regard to case.
- Imported passwords go to the vault (or the OS key store). If neither is available, the entries are still imported without passwords and the result says so.
- New profiles use the SSH agent, a 30-second keep-alive and no port forwards.
- Some entries are imported with something missing, such as a password we cannot read. These appear in the result's skipped list with a reason that starts "Imported without".
- Error messages never quote file contents.

## FileZilla

File: `sitemanager.xml`.

- Windows: `%APPDATA%\FileZilla\sitemanager.xml`
- macOS and Linux: `~/.config/filezilla/sitemanager.xml` (on Linux also `$XDG_CONFIG_HOME/filezilla/`)

The file is read with an XML parser that does not load external files. A file with a DOCTYPE or entity declaration is refused.

| Element | Use |
| --- | --- |
| `Folder` | Text directly inside it is the folder name. Nested folders are joined with "/". Folders deeper than 32 levels are skipped. |
| `Server` | One site. |
| `Name` | Site name. The host if empty. |
| `Host`, `Port` | Host and port. The port defaults to 22 for SFTP, 21 for FTP and 990 for implicit FTPS. |
| `Protocol` | See below. |
| `EncryptionType` or `Encryption` | For plain `Protocol` 0 only. Text containing "implicit" gives implicit TLS, "explicit" gives explicit TLS, "plain" gives none. [Likely] |
| `User`, `Logontype` | Logon type 0 is anonymous, so no user name or password is read. |
| `Pass` | Read only when `Logontype` is 1 (normal) or absent; other logon types ignore `Pass`. With `encoding="base64"` the decoded text is the password. Any other encoding is a password protected by FileZilla's master password: the site is imported without it. |
| `Keyfile` | SFTP only. Becomes the identity file. |

Protocol numbers:

| Number | Result |
| --- | --- |
| 0 | FTP. Security from the encryption element, plain FTP if absent. |
| 1 | SFTP, imported as an SSH profile. |
| 3 | FTPS, implicit TLS. |
| 4 | FTPES, explicit TLS. |
| 6 | Insecure FTP, imported as plain FTP. |
| Any other | Skipped: not supported (for example S3, WebDAV, cloud storage). |

Skipped for: no host, invalid port, unsupported protocol. Master-password passwords are the only thing left out of an imported site.

## PuTTY

PuTTY stores no passwords, so none are imported.

- Linux and macOS: one file per session in `~/.putty/sessions/`. The file name is the URL-encoded session name. Each line is `Key=Value`.
- Windows: the registry key `HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions`. Boafodesk runs `reg.exe query <key> /s` without a shell and reads its output. Each session is a subkey whose name is URL-encoded.

Picking a file reads that one session. Picking a folder reads every file in it. On Windows the pick dialog chooses a folder only.

| Field | Use |
| --- | --- |
| Session name | URL-decoded, for example `My%20Server` becomes "My Server". There are no folders. |
| `HostName` | Host. `user@host` is split into user and host. |
| `UserName` | User name. Wins over a name in `HostName`. |
| `PortNumber` | Port. Registry values are hexadecimal and are converted. Default 22. |
| `Protocol` | Only `ssh` (or absent) is imported. |
| `PublicKeyFile` | Becomes the identity file. |
| `ProxyMethod` | Anything other than 0 means a proxy. The session is skipped, because it would not connect without it. |

The "Default Settings" session is PuTTY's template and is ignored. Skipped for: other protocols (telnet, serial, raw, rlogin), a proxy, no host, invalid port.

PuTTY's own key format (`.ppk`) may not load in the SSH library Boafodesk uses. The path is imported as written. If a key fails to load, convert it to OpenSSH format with PuTTYgen ("Conversions", "Export OpenSSH key") and set the new path in the profile. A Windows path such as `C:\Users\me\key.ppk` is also meaningless on another OS.

## MobaXterm

File: `MobaXterm.ini`.

- `%APPDATA%\MobaXterm\MobaXterm.ini`
- `Documents\MobaXterm\MobaXterm.ini` in the user's home folder

Files with a UTF-16 or UTF-8 byte order mark are decoded. MobaXterm only runs on Windows, so there is no default place on macOS or Linux. Pick a copied file instead.

Sessions live in `[Bookmarks]` and `[Bookmarks_N]` sections. In each section, `SubRep=` is the folder, with `\` between levels. The other lines are `Name=value`. A session value looks like this:

```
#<icon>#<type>%<host>%<port>%<user>%...
```

| Type | Result |
| --- | --- |
| 0 | SSH profile. |
| 7 | SFTP, imported as an SSH profile. [Likely] |
| 6 | FTP, imported as a plain FTP site. Newer TLS options are not read. [Likely] |
| 1, 2, 3, 4, 5, 8 to 14 | Skipped: Telnet, Rsh, Xdmcp, RDP, VNC, serial, file, shell, browser, Mosh, AWS S3, WSL. |

Only host, port and user are read. A user of `<default>` or empty means no user name. Private key settings in later fields are not read.

Saved passwords are in a `[Passwords]` section, encrypted with MobaXterm's own key. They cannot be read, so sessions with an entry there (`user@host` or `host`) are imported without a password and listed as such. Skipped for: other session types, no host, invalid port.

## Tabby

File: `config.yaml`.

- macOS: `~/Library/Application Support/tabby/config.yaml`
- Linux: `~/.config/tabby/config.yaml` (or `$XDG_CONFIG_HOME/tabby/`)
- Windows: `%APPDATA%\tabby\config.yaml`

The file is parsed as plain YAML: no custom tags, a small limit on aliases.

| Field | Use |
| --- | --- |
| `profiles[].type` | Only `ssh`. Built-in shells (`local`, or `isBuiltin: true`) are ignored. Other types (telnet, serial) are skipped. |
| `profiles[].name` | Name. |
| `profiles[].group` | Folder. If it matches an entry in `groups`, that group's name is used. A "/" in a name becomes "-". |
| `options.host`, `options.port` | Host and port. Default port 22. |
| `options.user` | User name. |
| `options.privateKeys` | The first path becomes the identity file. |
| `options.jumpHost` | The id of another profile. If found, its host, port and user become the jump host. If not, the profile is imported without one and listed in the skipped list. |

Passwords live in the OS keychain, so none are imported. Skipped for: unsupported type, no host, invalid port.
