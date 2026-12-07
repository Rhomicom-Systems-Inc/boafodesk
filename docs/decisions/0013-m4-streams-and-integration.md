# Decision record 0013: M4 streams and integration

Date: 2026-12-07. Status: accepted. Chosen by: the stream agents (sections 1 to 3), the consultant model (4.3) and the lead agent (the rest of section 4). Owner should review: yes, items 1.4, 1.8, 1.9, 1.11, 2.3, 3.1, 3.2, 3.4, 3.5, 4.3 and 4.4.

## 1. Main side and net-host (feature/m4-core)

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 1.1 | How speed-main gets its Electron parts | Import Electron directly, or inject them | Injected: `createNetHost`, `windowIds`, `onWindowClosed`, `saveCsvPath`, `isOnBatteryPower`, plus clock, timers and ids. Only `main.ts` imports Electron, so the logic is tested with fakes |
| 1.2 | `detectedLabel` | SSID, or English text | The SSID or "". The UI translates the kind. A known SSID is kept when a later probe has none, because macOS can redact it |
| 1.3 | CSV network column with no name or SSID | English text, or the kind id | The kind id ("wifi", "unknown"). Main has no translated strings |
| 1.4 | CSV format | With or without BOM, which formula guards | UTF-8 without BOM, CRLF line ends, numbers rounded to 3 decimals. Cells starting with `=`, `+`, `-`, `@`, tab or CR get a leading quote |
| 1.5 | Linux kind, metered and SSID | `iw`, or nmcli | nmcli in terse mode, one call for kind and metered. Without NetworkManager, the kind comes from the interface name and the SSID is null |
| 1.6 | macOS kind | networksetup, or `ipconfig getsummary` | `ipconfig getsummary`, the same call that gives the SSID |
| 1.7 | Windows virtual adapters | Name filter, or `Get-NetAdapter -Physical` | Both: physical adapters that are up, then the name filter |
| 1.8 | Default route through a VPN | Look for the network under it, or give up | Give up: kind "other", no MAC, so results go under "unknown" |
| 1.9 | Scheduler check order | As listed, or cheap checks first | Battery, consent, provider available, busy, then the probe (offline, metered), then busy again. The probe runs commands, so it is last. A failed probe uses the last known network |
| 1.10 | Probe interval while the live chart is open | Any | Every 3 minutes while a window subscribes, plus once when the first subscription starts |
| 1.11 | `speed:startup` when the setting is off | Keep the "first window" flag, or use it up | The first call uses it up either way, so turning the setting on later does not open the dashboard in the next window |
| 1.12 | Errors that reach the renderer | Generic text from main, or none | Database and probe failures send phase "error" with no message, and the UI shows its own text. Runner messages pass through, capped at 1,024 characters |
| 1.13 | net-host restarts | Always, or only while sampling | Only while sampling, at most 3 a minute. Probes start it on demand |

## 2. Dashboard tab (feature/m4-ui)

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 2.1 | Testing without a canvas | Mock uPlot, or inject a plot factory | A `createPlot` factory. Only `renderer.ts` passes the uPlot one |
| 2.2 | Saved tab state | More fields, or range and network only | Range (default 7 days) and network only. Bad values fall back to defaults |
| 2.3 | Jitter on the result card, since `speed:test` has no jitter | Leave it out, or look it up | Read from the history row with the status's `resultId`. Adding jitter to the status contract would be cleaner |
| 2.4 | Provider for Run test | Always the setting, or a picker | A picker that starts from the setting and affects manual runs only. Unavailable providers are disabled and labelled |
| 2.5 | Drawing while hidden | Draw always, or defer | Defer while the tab is not visible or has no size. The data keeps updating and the chart draws once when shown |
| 2.6 | Chart colors | Hard-coded, or CSS variables | `--kd-speed-*` variables read when the chart is made. Series also differ by dash pattern, and a text summary is given |
| 2.7 | Schedule choices | Free number, or a fixed list | Off, 15, 30, 60, 120, 240, 360, 720 and 1,440 minutes. A stored value outside the list shows as "custom" |
| 2.8 | Privacy notice and merge confirmation | Native dialog, or in-tab | An in-tab modal dialog with focus kept inside. It covers the whole window while open |

## 3. Test runner page (feature/m4-runner)

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 3.1 | The hidden page | A hidden BrowserWindow, or a WebContentsView that is never shown | The WebContentsView. It does not count as a window, so it never keeps the app open, and timers run at full rate. Main keeps a reference so it is not garbage collected mid-test |
| 3.2 | How the built page is served | file://, a plain custom scheme, or a privileged `kd-speed` scheme | Privileged `kd-speed://runner`, handled only in the runner's in-memory session. file:// pages get no cross-origin timing detail, which the Cloudflare library needs, and an unprivileged scheme breaks the `'self'` policy and workers |
| 3.3 | Page policy in dev | Keep the app policy, or replace it on the runner session | Replace it. The app's `connect-src 'self'` blocks every provider. The request allow-list limits the hosts |
| 3.4 | Cloudflare settings | Library defaults, or our own | Our own list without packet loss, result logging off, no TURN, 3 failed requests allowed, stop at 90 s so the test ends before main's 120 s limit |
| 3.5 | M-Lab figures | Client or server figures | Latency from MinRTT, jitter from RTTVar, upload from bytes the server received, download from the client mean. The library's error text is never passed on, because it can hold access tokens |
| 3.6 | LibreSpeed client | Bundle the official client, or write one | Our own client from the HTTP endpoints: 10 pings with the first dropped and the median kept, 10 s per direction after a 2 s warm-up, 4 download and 3 upload streams. No LGPL code is copied |
| 3.7 | Closing the runner during a test | Resolve, reject with Error, or reject with AbortError | AbortError, handled the same as a cancel |
| 3.8 | A malformed message from the page | Ignore, or fail the test | Log it and fail with a generic message, so a broken page cannot hang until the timeout |
| 3.9 | Passing the port to the page | Through contextBridge, or window.postMessage | The preload posts it to the window. A MessagePort cannot cross contextBridge |

## 4. Integration

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 4.1 | Scheme registration | Each package calls registerSchemesAsPrivileged, or one call | One call in the app entry with the file and runner schemes. Electron keeps only the last call, so a second call dropped the file scheme's flags |
| 4.2 | Dashboard strings showed raw keys | Register strings under "dashboard", or name the namespace on each key | The tab adds "speed:" to every key. The tab kind id is "dashboard" but the strings are in "speed". The test translator now resolves only "speed:" keys, so the unit tests catch it |
| 4.3 | axe found nested-interactive in the tab strip once a tab is open at startup | Mouse-only icons with keys on the tab, exclude the tab strip from axe, or move the icons out of the tab | Mouse-only icons. The tab takes Delete to close and Shift+F10 or the context menu key for its menu, and announces them with `aria-keyshortcuts`. Excluding the tab strip would break the zero-violation rule. This changes M1 tab behavior |
| 4.4 | The M2 end-to-end test read the wrong SSH tab | Wait longer, or read the visible tab | The visible tab. With the dashboard in front, the first SSH tab in the page is the restored one, not the one the test connected |
| 4.5 | LibreSpeed acceptance server | An in-process fake, or the official container | The official image, pinned by digest, started with Docker. The test skips without Docker, so the macOS CI job skips it |
| 4.6 | Seeding 9,000 results for the render test | Through the app, or straight into the database | Straight into the database, with Electron run as Node so better-sqlite3 loads its Electron build |
| 4.7 | `@kentedesk/storage` in speed tests | Relative path, or a devDependency | A devDependency, so the tests import it by name |
