# Decision record 0020: UI review and polish plan

Date: 2026-12-08. Status: accepted. Chosen by: the owner. Owner should review: no.

Records the approved choices for [the UI review and enhancement plan](../ui-review-and-enhancement-plan.md).

| # | Question | Options | Choice and reason |
| --- | --- | --- | --- |
| 1 | Window titlebar style | Integrated titlebar (`hiddenInset` on macOS, `titleBarOverlay` on Windows, native on Linux) with centered `<active tab> · Boafodesk`, or keep native OS titlebar with dynamic window title | Integrated titlebar on macOS and Windows with native Linux fallback, matching the six approved theme samples |
| 2 | Top launcher toolbar | Compact icon-plus-label bar integrated into chrome, or remove bar in favor of a `+` new-tab menu and Command Palette | Compact icon-plus-label bar with `flex-wrap: wrap` and existing accessible button names, so all six E2E suites remain valid |
| 3 | Per-tab `⋮` actions button | Show `⋮` only on tab hover and focus-within (keeping right-click and `Shift+F10`), or remove `⋮` completely | Show on tab hover and focus-within while keeping right-click and `Shift+F10` |
| 4 | Status bar content | Show active tab metadata on the left and optional Speed throughput on the right (moving version/platform to Settings / About), or keep version/platform in the status bar | Move version/platform to Settings / About and group active tab metadata on the left with optional Speed throughput on the right |
| 5 | Release pacing | Ship Phase 1 (shared `packages/ui` foundation and P0 layout hotfixes) first as `v0.7.1` followed by `M5.5` for Phases 2 to 4, or combine everything into one `M5.5` milestone | Ship Phase 1 P0 hotfixes first as `v0.7.1` so IP Scanner and broken layouts land immediately, then run `M5.5` for Phases 2 to 4 |
