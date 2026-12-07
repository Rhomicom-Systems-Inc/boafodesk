# Decision record 0009: M2 streams and integration

Date: 2026-12-07. Status: accepted. Chosen by: the stream agents (sections 1 to 4) and the lead agent (section 5). Owner should review: yes, items 2.2, 2.11, 3.1, 3.2, 3.9, 4.4 and 5.3.

## 1. Terminal

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 1.1 | Save the folder alone when secrets are unavailable | Save nothing, or save the folder unsealed | Save nothing. The tab state already keeps the folder reported by OSC 7, so it survives anyway |
| 1.2 | A sealed file while the vault is locked at restore | Delete it, or keep it | Keep it, so a later unlock can read it. A file that cannot be opened while the store is available is deleted |
| 1.3 | Which pastes ask first | More than one line only, or any line break | Any line break, including one trailing newline, because that would run the command at once. The confirm shows even with bracketed paste on |
| 1.4 | Scrollback buffer in main | Keep 256 KiB, or raise it | 1 MiB, so the 10,000-line restore cap can be reached |
| 1.5 | WSL start folder | Set the pty folder, or pass `--cd` | `wsl.exe -d <distro> --cd <folder>`. Distro names that start with "-" or hold control characters are refused |
| 1.6 | Unknown shell id | Error, or default shell | Default shell. With no id, `terminal.defaultShell` decides |
| 1.7 | Key bindings | Several | Ctrl+Shift+` for a new terminal and Ctrl+Shift+5 for split right, literal Ctrl on macOS too |

## 2. Vault

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 2.1 | Vault key structure | Use the password-derived key directly, or a random data key wrapped by it | A random data key. A wrong password and a damaged file give different errors, and only the data key stays in memory while unlocked |
| 2.2 | What a password change re-encrypts | Only the wrapped key, or a new data key and every secret | A new data key and every secret, so an old password plus an old copy of the file cannot open the new one. Cost: scrollback sealed before the change is not restored. The dialog says so |
| 2.3 | scrypt cost | Lower, or N=2^17, r=8, p=1 | N=2^17, r=8, p=1 (about 128 MiB and a few hundred ms per guess). Files carry their own cost, and reads accept at most N=2^20 and r=32 so a crafted file cannot exhaust memory |
| 2.4 | Password normalization | Raw bytes, or NFC | NFC, so the same characters give the same key on every system |
| 2.5 | Linux `basic_text` and `unknown` safeStorage backends | Accept, or treat as unavailable | Unavailable: they give no real protection. The user can create a master-password vault instead |
| 2.6 | Interrupted vault creation | Ignore, or finish later | The vault file is written before `secrets.json` is removed. The next unlock moves leftovers in |
| 2.7 | Locked or no backend | Return null, or throw | Locked: reads and writes throw "The vault is locked". No backend: get returns null, set and seal throw |
| 2.8 | Import conflicts | Keep existing, or replace | Replace. The import dialog says so |
| 2.9 | Export file type | Generic, or dedicated | `.kdsecrets` |
| 2.10 | Unlock rate limit | Add one, or rely on scrypt cost | scrypt cost. Anyone with the file can guess offline anyway |
| 2.11 | Damaged `secrets.json` or `vault.json` at startup | Ignore, or refuse to start | Refuse to start with a clear message, so the file is never overwritten. A recovery path (rename the file and start empty) is left for the owner |
| 2.12 | Sync or async safeStorage | Async, or sync | Sync, because `seal` and `unseal` are synchronous in the contract. Revisit if Electron removes the sync calls |

## 3. SSH engine and parsers

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 3.1 | `@revoked` scope | Only for matching hosts (OpenSSH), or every host | Every host. Stricter than OpenSSH |
| 3.2 | `@cert-authority` lines | Accept certificates signed by the CA, or never | Never in M2. Safe support needs signature, principal and validity checks. A certificate host key can still be accepted by its exact bytes through the unknown-key prompt |
| 3.3 | Default identity files | The brief's order, or OpenSSH's | OpenSSH 9.9's order. Security-key types are dropped because ssh2 cannot use them. Missing files are skipped without a notice, as ssh does |
| 3.4 | `Match exec` and other criteria that cannot be evaluated | Treat as false, or never apply the line | Never apply, even when negated, so no setting is applied on a guess |
| 3.5 | Bad config values | Fail like OpenSSH, or ignore the line | Ignore the line, so later lines can still supply the value |
| 3.6 | Where host keys are checked | remote-host or main | Main, for each hop. remote-host refuses to send any authentication before main answers, and a read error counts as a refusal |
| 3.7 | When a typed secret is saved | On answer, or after it worked | After it worked: the passphrase decrypted the key, or the password led to a ready hop. Only sessions saved as profiles offer "Save" |
| 3.8 | Auth order | Saved password before or after keyboard-interactive | none, agent, keys, saved password, keyboard-interactive, then an asked password |
| 3.9 | known_hosts files read | Several | `~/.ssh/known_hosts`, `/etc/ssh/ssh_known_hosts` (`%ProgramData%\ssh` on Windows), `UserKnownHostsFile` from the config, and Kentedesk's own file. New entries are written hashed to Kentedesk's own file only |
| 3.10 | Corrupt profiles file | Overwrite, or refuse | Refuse, so it is never overwritten |
| 3.11 | Who may use a connection | Any window, or the attached one | Write, resize and disconnect need the attached window. Forwards and SFTP calls do not, so the sidebar works from any window. A transfer can be cancelled only by the window that started it |
| 3.12 | Download onto an existing local file | Ask, or overwrite | Overwrite. Remote names with "..", "/", "\" or NUL are refused |
| 3.13 | Symlinks to folders during transfers | Follow, or skip | Skip. Symlinks to files are followed |

## 4. SSH tab, sessions and SFTP sidebar

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 4.1 | Events that arrive before `ssh:connect` returns | Drop, or buffer | Buffer and replay once the connection id is known |
| 4.2 | A restored SSH tab | Reconnect, or show a placeholder | A placeholder with a Reconnect button. `ssh.autoReconnect` (off by default) reconnects on its own |
| 4.3 | Rename and new folder in the sidebar | A dialog, or an inline form | An inline form, because the contracts have no text-input dialog |
| 4.4 | Folder tracking for shells that do not report it | Nothing, or a snippet | A button types a bash or zsh snippet into the shell. The shell echoes the line once |
| 4.5 | Sidebar selection | Single, or multi | Multi. Download and delete act on the selection, rename needs one item |
| 4.6 | Key bindings | Several | CmdOrCtrl+Alt+K for quick connect and CmdOrCtrl+Alt+S for the sessions view |

## 5. Integration

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 5.1 | How a renderer package shows a status item at startup | Wait for its first command, or a new hook | A new optional `RendererModule.activate(services)`, run once the workbench exists. The vault uses it for "Vault locked" |
| 5.2 | How end-to-end tests read terminal text with WebGL on | Expose the terminal object, or a setting | A `terminal.gpuRendering` setting (on by default). Tests turn it off to read the DOM rows. It also helps users with broken graphics drivers |
| 5.3 | The toolbar's "New SSH" button, which could not open a tab without a target | Keep it, or replace it | Replace it with "SSH: Quick connect" |
| 5.4 | Main validation of `ssh.autoReconnect` | Leave it renderer-only, or register it in main too | Register in main too, from the same definition, so `settings:set` accepts it |
