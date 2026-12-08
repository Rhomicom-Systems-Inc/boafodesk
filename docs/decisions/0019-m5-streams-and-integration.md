# Decision record 0019: M5 part 1 streams and integration

Date: 2026-12-08. Status: accepted. Chosen by: the stream agents (sections 1 to 3) and the lead agent (section 4). Owner should review: yes, items 1.1, 1.6, 2.3, 3.3, 3.10, 3.12 and 4.3.

## 1. Scanner engine (feature/m5-netscan-engine)

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 1.1 | How mDNS names are asked | Multicast query, or unicast to the host | Unicast to the host's port 5353 with the unicast-response bit, and only on local subnets. A multicast query would reach every device on the link for each host |
| 1.2 | Where NetBIOS names are asked | Every target, or local and private only | Local and private targets only. NetBIOS should not leave the network |
| 1.3 | How a Windows ping reply is told from "destination unreachable" | Exit code only, or exit code and output | Exit code 0 and "TTL=" in the output. Windows ping exits 0 for some unreachable replies |
| 1.4 | Round-trip time | Wall clock, or the ping output | The time the ping output reports, with the wall clock as a fallback |
| 1.5 | Ports tried when ping gets no answer | One port, or a short list | 80, 443, 22, 445 and 3389, in that order, stopping at the first answer. A refused connection counts as alive |
| 1.6 | When `permissionDenied` is set | Any denied probe, or a pattern | Every TCP probe to a local subnet was denied, none answered or timed out, and the gateway was denied too. One silent host never sets it |
| 1.7 | A scan-host crash | Restart and resume, or end the scan | End the scan with an error. The next scan starts a new process. After 3 crashes in 60 s a new start is refused |
| 1.8 | The port probe cap reached mid-host | Drop the host's ports, or keep what was checked | Keep the partial list for that host. Later hosts get `openPorts: null` |
| 1.9 | Network and broadcast addresses | Always skip, or only for large ranges | Skip them only for a /24 or wider. In a /30 or a range they can be real hosts |
| 1.10 | Octets with leading zeros ("010") | Read as decimal, octal, or refuse | Refuse. Other tools read them as octal, so either reading would surprise someone |
| 1.11 | Rate bucket size | One second of rate, or less | 0.1 s of rate, so a scan cannot burst a full second of probes at the start |
| 1.12 | Where the vendor list lives | Database, or files in userData | `userData/netscan/oui.json` for its state and the CSV beside it, written atomically |
| 1.13 | When the vendor is filled | In scan-host, or in main | In main, when a host arrives. scan-host does not read files |
| 1.14 | Which scans can be saved | Finished only, or any that is not running | Any scan that is not running, cancelled and failed ones included, so partial results are kept |
| 1.15 | Saved scan storage | A table per field, or one row per host | One row per host with the host as JSON, validated again on read |
| 1.16 | Closing the window that started a scan | Main cancels, or the tab does | The tab cancels on close (2.6). Main does not watch windows, so a moved tab keeps its scan |
| 1.17 | Batching | One interval, or two | scan-host posts every 100 ms and main sends to windows every 250 ms. A phase change is sent at once |
| 1.18 | Texts from main (errors, dialogs, CSV headers) | Translated, or English | English, as the rest of main is |

## 2. Scanner tab (feature/m5-netscan-ui)

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 2.1 | Which hosts the grid shows | All probed, or alive only | Alive only. Saved scans and the CSV store only alive hosts too |
| 2.2 | The results grid | A table element, or an ARIA grid | A custom ARIA grid with 28 px rows, row windowing, one repaint per frame, `aria-activedescendant` and multi-select, so a /16 stays fast |
| 2.3 | Actions on several selected hosts | No cap, or a cap | At most 8 tabs per action. The browser link prefers 443, 8443, 80 then 8080. SSH and SFTP use the open port named "ssh", else 22 |
| 2.4 | Opening a host in the browser | A new IPC channel, or `window.open` | `window.open`, which main's window-open handler passes to the existing safe external opener (http and https only) |
| 2.5 | What the tab keeps when moved or restored | Target only, or more | Target, port profile, custom ports, the vendor notice choice and the running scan id |
| 2.6 | Closing the tab | Cancel any scan, or only its own | Cancel only a running scan this tab started |
| 2.7 | Events for another scan | Ignore, or follow | A new scan id clears the results and the tab follows it, so two tabs show the same scan |
| 2.8 | Large diffs | Draw everything, or cap | At most 500 rows per section, with a count of the rows left out. Changed fields are marked and named |
| 2.9 | Sort | Persisted, or not | Not persisted. Empty values sort last, ties by IP |
| 2.10 | Wake-on-LAN for several hosts | One request, or one per host | One `scanner:wake` per selected host with a MAC. Main picks the broadcast address |

## 3. Signing, Flatpak and release (chore/m5-release)

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 3.1 | Builder config format | YAML, or TypeScript | `electron-builder.ts`, so signing options are added only when their environment variables are set |
| 3.2 | macOS entitlements | Several, or the minimum | `allow-jit` only, in `entitlements.mac.hardened.plist`. More can be added if a signed build shows a need |
| 3.3 | Testing signing without the owner's certificate | Skip, or a throwaway certificate | CI signs with a self-signed certificate in a temporary keychain, and adds `disable-library-validation` only for that test build. Release builds never get it |
| 3.4 | The temporary keychain | Default keychain, or added to the search list | Added to the search list and the old list restored after, by `scripts/mac-test-keychain.sh` |
| 3.5 | How the app knows its team id | Hard-coded, or written at build time | Written into `extraMetadata.boafodeskBuild.macTeamId` at build time, and checked once after startup, so the updater only trusts updates from a signed build |
| 3.6 | Partial macOS secrets | Build unsigned, or fail | Fail. A release is signed and notarized with all six secrets or ad-hoc signed with none |
| 3.7 | Notarization credentials | Apple ID, or App Store Connect API key | API key, written to a file in the runner's temp folder. Secrets go through `GITHUB_ENV` with a random delimiter |
| 3.8 | Windows signing | Wire a service now, or a stub | A stub: `BOAFODESK_WIN_SIGNING` throws until the owner picks a signing service |
| 3.9 | Flatpak runtime | 24.08, or 25.08 | Freedesktop 25.08, the current one |
| 3.10 | Flatpak file access | Portal only, or the home folder | `--filesystem=home`. An editor and file transfer app needs to open and save files by path |
| 3.11 | When the Flatpak is built | Every Linux build, or on request | Only when `flatpak` is named as a target |
| 3.12 | Terminals in the Flatpak | Run inside the sandbox, or refuse | Refuse with a clear error. A shell inside the sandbox would not see the user's tools. The terminal commands stay visible |
| 3.13 | Updates in the Flatpak | Use the updater, or not | Not. Flatpak updates come from the remote it was installed from |

## 4. Integration

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 4.1 | Merging the three streams | | All three merged into `integration/m5` with no conflicts |
| 4.2 | Docker acceptance test | Run on the host, or in a container on the test network | In a container on the network (`packages/netscan/acceptance`), so ping, ARP and Docker's DNS behave as on a LAN. It drives `registerNetscanMain` with the real probes in one process. It checks that the four containers are found, ports 22, 80, none and 445, reverse DNS names, MACs and no vendor, and that unused addresses are not reported. The container that drops ICMP is found only through the TCP fallback. A CI job runs it on Ubuntu |
| 4.3 | The Flatpak in the release workflow | Same leg as AppImage, deb and rpm, or its own | Its own leg, allowed to fail. The Flatpak has not been built on a real runner yet, and a failure must not stop the other Linux installers or the checksums. The release checklist says to check it before publishing |
| 4.4 | End-to-end test of the scanner tab | Unit tests only, or an Electron test | `e2e/m5-scanner.spec.ts` scans 127.0.0.1 with two listening ports and one closed, saves the scan and runs axe on the tab. A second test checks that main refuses a declined public scan, a full scan of more than 16 addresses and a wake to a non-local broadcast |
| 4.5 | Cold start | Stream numbers, or a fresh comparison | A fresh comparison: median of 5 launches after a warm-up, twice, to the visible workbench. `milestone/m5` 824 and 857 ms, `integration/m5` 858 and 769 ms. The spread is noise; no regression measured |
