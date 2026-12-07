# Decision record 0011: M3 streams and integration

Date: 2026-12-07. Status: accepted. Chosen by: the stream agents (sections 1 to 4), the consultant model (6.1) and the lead agent (the rest of sections 5 and 6). Owner should review: yes, items 1.1, 1.6, 2.5, 2.5b, 2.6, 3.2, 3.3, 3.9, 4.2, 4.5, 4.9, 4.10, 4.15, 6.1, 6.3, 6.4, 6.6, 6.7 and 6.8.

## 1. SSH changes for transfers

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 1.1 | When remote-host creates the transfer extension | In the constructor, or on first use | On the first transfer message, so an engine that fails to start cannot take SSH down |
| 1.2 | Main's stop grace period for remote-host | Keep 1 s, or raise it | 3 s, to cover the 2 s wait for the engine and the 200 ms exit delay |
| 1.3 | `SftpFs.write` at an offset when the file is missing | Create it, or fail | Fail. Creating it would zero-fill the head and corrupt the result silently |
| 1.4 | `SftpFs.stat` on a symlink | lstat, or stat | stat, falling back to lstat for a dangling link |
| 1.5 | Closing file handles after an abort or error | Wait for the reply, or not | Do not wait, so an abort stays fast when the server is gone. A successful write still waits |
| 1.6 | `sshProfiles.add` with an id that exists | Overwrite, or reject | Reject, because the contract says "a new profile" |
| 1.7 | `sshConnectionLabel` while connecting | null, or the label | The label of any connection main still tracks |
| 1.8 | Cancelling a prompt in `connectSshWithoutShell` | Wait for the closed status, or reject now | Reject at once. Main ends the connection |
| 1.9 | Where the prompt panel gets its styles | Bare form, or the SSH root class | Wrapped in the SSH root class, with full height and background turned off |

## 2. Importers

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 2.1 | A site whose password cannot be read (FileZilla master password, MobaXterm encrypted store) | Skip it, or import it without the password | Import without the password and list it under "Not imported or incomplete" with the reason |
| 2.2 | Tabby jump host that does not resolve | Skip, or import without it | Import without it, with a note |
| 2.3 | PuTTY sessions that use a proxy | Skip, or import without the proxy | Skip with a reason, because the profile could not connect |
| 2.4 | XML safety | Rely on xmldom, or also refuse DOCTYPE | Refuse any DOCTYPE or ENTITY first, then parse. xmldom loads nothing external |
| 2.5 | FileZilla FTP security | Guess, or map by protocol number | Protocol 3 is implicit, 4 is explicit, 6 and 0 are none, and an encryption element can override protocol 0. The element names are from memory, not checked against a real file |
| 2.5b | FileZilla protocol 0 with no encryption element, and MobaXterm FTP | Plain, or explicit | Plain, which keeps what the user had |
| 2.6 | MobaXterm session type numbers | Which numbers mean what | 0 is SSH, 7 is SFTP, 6 is FTP. Others are skipped by name. From memory, not checked against a real file |
| 2.7 | A file that cannot be parsed | A result field, or an error | An error with a safe message. It never quotes file contents |
| 2.8 | Sources listed by detect | All, or only those with entries | Only sources with at least one importable entry. "Choose a file" is always offered |
| 2.9 | PuTTY "choose" | File only, or file or folder | File or folder. On Windows the dialog can pick only a folder |
| 2.10 | Tabby group names | Group id, or name | The name if the id matches, else the raw value. "/" in a name becomes "-" |
| 2.11 | Duplicates | Which fields match | Kind, lowercase host, effective port and user name |
| 2.12 | One entry fails to save | Stop, or continue | Record it and continue. Validation errors name fields, never values |

## 3. Transfer engine

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 3.1 | How an abort stops an FTP transfer | ABOR, or close the control connection | Close it and reopen the session. ABOR support varies and can hang |
| 3.2 | Upload command for a resume | STOR, REST+STOR, or APPE | SIZE first. APPE when the remote size equals the offset, REST+STOR otherwise. Some servers ignore REST before STOR |
| 3.3 | TLS check on FTPS data connections | Require the same certificate, or allow resumed sessions | Compare the fingerprint. A resumed TLS session without a certificate is accepted, because it can only resume the accepted session |
| 3.4 | PBSZ 0 or PROT P refused | Ignore, or fail | Fail, so data never goes in clear text on an FTPS connection |
| 3.5 | Which session serves browsing and folder expansion | Pool, or a separate session | The browsing session, reopened once if it broke |
| 3.6 | Unsafe remote names or missing sources | Skip silently, or a failed job | A failed job that is never retried automatically |
| 3.7 | Removing an unfinished download | Keep the `.kdpart`, or delete it | Delete it |
| 3.8 | Does a manual retry reset the automatic retry count | Yes, or no | Yes |
| 3.9 | Job state while waiting to retry | queued, or error | queued, with the last error kept. The UI may want a "waiting to retry" hint |
| 3.10 | Jobs when a connection ends | | A user disconnect of FTP cancels them. A lost SSH connection leaves them retryable (see 6.1) |
| 3.11 | Defaults before settings arrive | | 2 connections per server, 3 retries |
| 3.12 | Transfer rate | | Sampled every 200 ms over 3 s. 0 when not running |
| 3.13 | A top-level download source that is a symlink | Follow, or skip | Followed for files. A symlinked folder is not walked |
| 3.14 | Engine shutdown | | Waits up to 1.5 s for sessions to close |

## 4. Transfer tab and main

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 4.1 | Anonymous FTP password | Empty, "anonymous@", or an email | "anonymous@" |
| 4.2 | Connection id across FTP login retries | New id each time, or reuse | Reuse for up to 3 attempts |
| 4.3 | Accepting a changed certificate | Keep both, or replace | Replace, so one certificate is trusted per host and port |
| 4.4 | Engine crash | Drop jobs, or keep them as failed | FTP connections end with an error and jobs stay as failed until removed |
| 4.5 | Timeouts | | File calls 60 s. Remote-edit uploads 15 minutes, so large files can finish |
| 4.6 | Watching an edited file | The file, or its folder | The folder, so editors that save by rename are seen |
| 4.7 | Edit cache cleanup | On close, or also a sweep | On close and at shutdown, plus a sweep of folders older than 7 days at startup |
| 4.8 | Who may disconnect, answer prompts or resolve conflicts | Any window, or the owner window | The owner window |
| 4.9 | Shape of the realpath result | String, or `{path}` | Both are accepted, because the protocol does not say |
| 4.10 | A restored SFTP tab with a prompt pending | Show the prompt, or a placeholder | A placeholder, because the SSH prompt form is not exported |
| 4.11 | Key binding | | CmdOrCtrl+Alt+T |
| 4.12 | Queue buttons | Selection only, or all jobs | The selection, or all jobs when nothing is selected |
| 4.13 | Tab closed while connecting | Leave the connection, or end it | A connection that arrives late is ended |
| 4.14 | Enter on a remote file | Download, or edit | Edit |
| 4.15 | Delete in the local pane | Allow, or leave out | Left out, so local files cannot be deleted by accident |
| 4.16 | Start folders | | Remote: saved folder, then the site's, then the login folder. Local: saved folder, then the first project, then a notice with "Choose folder" |
| 4.17 | Shared file helpers | Share with ssh, or copy | Copied, to keep the packages apart |

## 5. End-to-end test

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 5.1 | The certificate question comes after the password question | Treat as a bug, or test what the app does | Test it, and check that no password reaches the server before the certificate is accepted |
| 5.2 | Proof that a second launch trusts the certificate | Watch prompt events, or rely on the listing | The listing. A certificate question would hold the connection |

## 6. Integration

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 6.1 | SFTP jobs after a network cut, whose SSH connection is gone | Move them to a new connection, reconnect silently, resume across jobs, or leave it | Chosen by the consultant model: move them. When the transfer tab reconnects, it asks main to move the old connection's unfinished jobs to the new one. Main agrees only when both reach the same host, port and user name with the same accepted host key. Silent reconnects would reuse credentials and host keys without the user |
| 6.2 | How a move is triggered | Automatic in main, or a request from the tab | A request from the tab (`transfer:queue:rebind`), so jobs never move to an unrelated SSH connection |
| 6.3 | Paused jobs on a lost SSH connection | Error, or stay paused | Stay paused, also after a move |
| 6.4 | Ended connections remembered for a move | Unbounded, or a cap | The last 64. They are forgotten when remote-host crashes |
| 6.5 | Retry count after a move | Keep, or reset | Reset the automatic count, so a cut does not use up the limit |
| 6.6 | Where an upload resumes | The remote size, or 1 MB below it | 1 MB below. ssh2 splits writes, and a cut can leave a gap of zeros just below the remote size. Up to 1 MB is sent again per resumed upload, FTP included |
| 6.7 | A folder walk cut short by a lost connection | Lose the rest, or walk again after a move | Walk again on the new connection, skipping files that already have a job |
| 6.8 | File and queue row names for screen readers | A separate label, or the visible text | The visible text, so what is read matches what is shown. The words "file" and "modified" are no longer read |
| 6.9 | Panes after transfers finish | Refresh by hand, or list again | List the folder again, grouped over 500 ms |
| 6.10 | Size and date text in a selected row | Keep the muted color, or the row color | The row color. The muted color was 3.18:1 on the selection background |
| 6.11 | Which window may move jobs to a new connection | Any window, or the owner | Chosen by the owner after review: only the window that owned the old connection when it ended and owns the new one now. A connection that ended while no window held it cannot be used |
