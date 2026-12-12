# Decision record 0024: VNC viewer, API client and user guide screenshots

Date: 2026-12-12. Status: accepted. Chosen by: the owner (items 1, 2, 6 and 9), and the lead agent with the consultant model's review (Fable 5.2) for the rest. Owner should review: yes, items 3, 4, 5, 7 and 8.

Updates the milestone list in [record 0014](0014-rename-polish-and-remote-assistance.md). Record 0014's items 2, 7 and 8 (remote assistance with no relay, after signing, with PAKE pairing) stay as they are.

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 1 | Two new features: VNC-style screen sharing with remote control, and an OpenAPI reader with an API tester | Fold them into M6, add them after 1.0, or add them before 1.0 | Before 1.0, as M5.6 (VNC viewer, v0.8) and M5.7 (API client, v0.8.x). Neither needs code signing, so both can run while M5's signing work waits on the owner's accounts. 0.9 stays reserved for the signed release candidate |
| 2 | What "VNC-style" adds to M6 | Make the M6 host accept any VNC viewer, or add a viewer for ordinary VNC servers | A viewer tab for ordinary VNC servers. M6 already covers app-to-app sharing. The VNC protocol has no pairing code check, so letting outside viewers reach an M6 host would undo M6's security model |
| 3 | Where the VNC viewer lives | Inside `packages/remote`, or its own package | Its own package, `packages/vnc`. M6 uses WebRTC and a PAKE and shares almost nothing with the VNC protocol. A shared remote-screen view can be pulled out later if one emerges |
| 4 | VNC library | Our own protocol client, or noVNC | noVNC core (MPL-2.0, used as a library, allowed by plan section 2) [Likely]. Its client accepts a WebSocket-shaped channel [Likely]. M5.6 opens with a one-day spike that proves a bridge from remote-host to the renderer, and that the license check passes |
| 5 | VNC encryption | The protocol's own TLS options, or SSH tunnels | SSH tunnels through a saved SSH session. noVNC's TLS options cannot run over a plain TCP bridge [Likely]. Direct connections warn every time, as plain FTP does |
| 6 | macOS Screen Sharing (Apple's sign-in method) in the first VNC release | Include, or leave out | Leave out. noVNC handles it poorly [Likely]. Version 1 offers VNC password sign-in through an SSH tunnel |
| 7 | Where API requests run | The renderer, net-host, or a new process | A new `api-host` utility process. net-host belongs to the speed dashboard. Requests from the renderer would hit CORS and expose cookies and secrets to the page |
| 8 | API client v1 scope | Full feature set, or a smaller first release | Smaller. Out of v1: pre-request and test scripts (`node:vm` is not a sandbox), multipart and file bodies, OAuth 2 flows, client certificates, timing breakdown, restoring the last response, and importing other apps' collections (which would also add product names that plan section 2 does not allow) |
| 9 | Screenshots in the user guide | None, Classic Light only, or Classic Light and Classic Dark | Both. A script captures every scene in each theme, and the guide shows the one that matches the reader's light or dark setting where the viewer supports it, with Classic Light as the fallback |
| 10 | How screenshots are made | By hand, or by a script | A Playwright script on the built app with fixed sample data, run on macOS so fonts render the same each time. Things outside the page (native menus, window buttons, glass materials, OS dialogs) are taken by hand once per OS |

## Risks noted with these choices

- noVNC's channel support, its ESM-only packaging and the license check are unconfirmed until the M5.6 spike.
- Electron `net` against undici for API requests is open until the M5.7 spike. `net` uses the OS certificate store and system proxy, which corporate networks need [Likely].
- An OpenAPI spec is untrusted input: its `$ref` links can point at local files or internal URLs. They are not followed without the user's consent.
- Screenshots can leak the capturing machine's username, hostname, home folder or IP addresses. The script fails a capture if any of them appear on the page.
