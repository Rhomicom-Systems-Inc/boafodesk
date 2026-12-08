# Decision record 0014: rename, workbench polish and remote assistance

Date: 2026-12-08. Status: accepted, pending the name check in plan section 3. Chosen by: the owner (items 1, 2, 7, 10 and 11) and the lead agent with the consultant model's review (items 3 to 6, 8 and 9). Owner should review: yes, items 3 to 6, 8 and 9.

Updates decision 2 (name) and decision 35 (milestones) in [record 0001](0001-product-decisions.md).

| # | Question | Options | Choice and reason |
|---|----------|---------|-------------------|
| 1 | Product name | Keep Kentedesk, or rename | Rename to Boafodesk ("boafo" means helper in Akan). The logo still combines a woven cloth pattern, a monitor and a helper |
| 2 | Remote assistance reach | Rendezvous and relay servers, or direct connections on a local network | Direct only, no server. No hosting cost, no third party sees connection data, and decision 32 (no telemetry) holds |
| 3 | When to rename | After 1.0, before signing, or now | Now, as M4.5. The app ID must be final before the first signed and notarized build in M5, and no release has reached users, so there is no data migration |
| 4 | How to run the rename | Inside a feature milestone, or alone | Alone, with one agent and no parallel streams. It touches every package and would conflict with any other branch |
| 5 | Polish items (tab wrapping, bulk close, merge windows, right-click menus, themes) | Fold into M5, or a milestone before it | M4.6, before M5. M5 already carries the scanner, signing and 1.0, and the polish items change every package's styles, which is cheaper before more UI is added |
| 6 | Glass scope | Translucent everywhere, or chrome only | Chrome only (title bar, tab strip, sidebars, menus). Editor and terminal stay opaque for readability, accessibility checks and terminal speed |
| 7 | Remote assistance timing | Before 1.0, or after | After 1.0, as M6. macOS ties Screen Recording and Accessibility grants to a signed app, so it needs M5's signing first |
| 8 | Remote assistance security | Code only, or code plus key exchange | A PAKE over the one-time code, with WebRTC fingerprints checked over the paired channel, view-only until the host approves control, private addresses only |
| 9 | Internal `kd-` prefixes and `kd-speed` scheme | Rename, or keep | Keep. Users never see them and end-to-end selectors depend on them |
| 10 | Logo | Five sample concepts: Woven Screen, Kente Stand, Partner Bubble, Weave Tile, Title Band | Weave Tile: a diagonal woven pattern fills the app tile, with a white monitor and terminal prompt in the middle. Sizes of 32 px and below use a simplified weave |
| 11 | Themes | Ship a subset of the six samples, or all | All six: Classic Dark (default), Classic Light, Kente Night, Dusk Glass, Frost Glass and Emerald Glass |
