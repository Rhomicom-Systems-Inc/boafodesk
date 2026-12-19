# Boafodesk UI review and enhancement plan

Status: implemented in `v0.7.1` to `v0.7.4` (historical plan). Original date: 2026-12-08. Target version: v0.7.0 (`8c24849`). Approved choices are recorded in [decision record 0020](decisions/0020-ui-polish-plan.md). Decision #2 (keeping the horizontal top launcher toolbar) was later superseded by [decision record 0039](decisions/0039-move-new-toolbar-to-file-menu.md) in `v0.8.13`.

This document reviews the Boafodesk user interface across the desktop shell and all renderer packages, compares the current UI against the six approved theme samples (Classic Dark, Classic Light, Kente Night, Dusk Glass, Frost Glass, Emerald Glass) and the Weave Tile brand assets in `docs/brand/`, and sets out a phased enhancement plan. Code observations from source inspection are marked `[Verified]`. Visual or layout consequences inferred from CSS and DOM rules are marked `[Likely]`.

## 1. Review summary (v0.7.0)

### What is already working well

- The theme token architecture in `packages/ui/src/theme/tokens.ts` and `packages/ui/src/theme/themes.ts` defines 53 semantic tokens (`--kd-*`) across all six themes, plus solid and high-contrast variants `[Verified]`. Automated tests in `packages/ui/src/theme/themes.test.ts` enforce WCAG AA contrast (4.5:1 for text, 3:1 for UI borders and indicators) across every theme in solid and high-contrast modes `[Verified]`.
- Native window materials in `apps/desktop/src/main/appearance.ts` switch at runtime between macOS vibrancy (`under-window`), Windows 11 Mica (`background-material` on build 22621 and later), and solid backgrounds when the OS requests reduced transparency or high contrast `[Verified]`.
- Multi-row tab wrapping, combined bulk-close risk confirmations, cross-window tab merges, and native pane context menus work end to end in `packages/workspace` `[Verified]`.
- Functional coverage spans Markdown live preview and source editing, CodeMirror code editing, local and SSH terminals, SFTP/FTP/FTPS transfers, the speed dashboard, the IP scanner, and Settings `[Verified]`.

### Why the UI still needs polish and has broken layouts

- `packages/ui` ships only `i18n` and theme token helpers, with zero shared UI primitives, CSS classes, or icon assets `[Verified]`. Each UI package (`workspace`, `netscan`, `speed`, `ssh`, `transfer`, `vault`, and desktop `settings`) hand-built its own buttons, inputs, selects, checkboxes, cards, toolbars, and modal dialogs `[Verified]`. That produces mismatched paddings, border radii, hover states, button orders, and z-indices across tabs `[Verified]`.
- Several packages map the wrong semantic tokens: `--kd-border` is used on inputs and buttons instead of `--kd-input-border` and `--kd-button-border`, `--kd-button-bg` is used as a container surface on cards and dialogs, and translucent `--kd-menu-bg` is applied to modal dialogs that must stay opaque `[Verified]`. Floating menus and tooltips omit `backdrop-filter` in glass themes `[Verified]`.
- Automated Playwright and axe checks inspect ARIA attributes and solid-mode color contrast, not element bounding-box overlap, CSS selector collisions, or visual parity against the six approved theme samples `[Verified]`. Because of that gap, severe layout failures such as overlapping controls in the IP Scanner tab passed CI `[Verified]`.

## 2. Gap analysis against the six approved theme samples and brand assets

| Surface | Approved theme samples and brand specs | Current implementation (`v0.7.0`) |
| --- | --- | --- |
| Window titlebar and top chrome | Integrated titlebar with inline traffic lights and centered `<active tab> · Boafodesk` title. On Kente Night, the 4 px woven band sits directly beneath the titlebar. No cluttered top strip of text buttons. | Static native OS titlebar stuck on `"Boafodesk"` (`apps/desktop/src/main/windows.ts:26-43`). Below it sits `.kd-toolbar`, a full-width strip of 8 to 9 bordered text buttons with no `flex-wrap: wrap` (`Workbench.tsx:423-446`, `workbench.css:13-36`). Near `minWidth: 640`, buttons clip horizontally `[Likely]`. |
| Tab strip and tab pills | Rounded tab pills (`6 px` radius) with breathing room between tabs and rows, compact type/extension badges (`MD`, `TS`, `>_`, `SSH`, `SFTP`, `NET`, `CSS`, `YML`, `IP`, `{}`, `SET`) filled with accent and `--kd-on-accent` on the active tab, a 2 px bottom accent bar, and one close `×` icon. | Flat rectangular tabs with `--dv-tab-border-radius: 0` and `--dv-tab-margin: 0` (`workbench.css:440-443`). No type badges exist. Every tab permanently shows both `⋮` and `×` (`Workbench.tsx:198-221`). Wrapped rows sit tight against each other and use default OS scrollbars past `maxRows`. |
| Context menus and floating popups | `8` to `10 px` radius, soft elevation shadow, transparent resting items, full accent hover/focus highlight with `--kd-on-accent` text, right-aligned muted shortcut labels (for example `Del`), and frosted blur in all three glass themes. | `.kd-menu-item` inherits `.kd-toolbar-button` fill (`--kd-button-bg`) instead of transparent background (`workbench.css:21-36`), uses `4 px` radius, uses muted hover fill, and has no shortcut column. Zero `backdrop-filter` rules exist anywhere in the codebase (`grep` confirms none), so opaque text bleeds sharply through translucent `--kd-menu-bg` on `.kd-menu`, `.kd-quickpick`, and CodeMirror `.cm-tooltip` `[Likely]`. |
| Activity bar and sidebar | Uppercase section headers (`EXPLORER`, `SESSIONS`), airy indentation, inset active row highlights, green connected / muted idle status dots next to SSH sessions, and crisp 1 px dividers. | Activity bar renders rotated vertical text (`writing-mode: vertical-rl; transform: rotate(180deg)`, `workbench.css:70-73`) instead of icons. `.kd-sidebar-resizer` is a permanent 4 px solid `--kd-chrome-border` stripe (`workbench.css:109-114`). SSH sessions show no status dots and use ASCII `v` and `>` twisties (`sessions-view.ts:154`). Sidebars paint opaque hover/selection fills and opaque `--kd-border` dividers over translucent `--kd-chrome-bg`. |
| Status bar | Compact muted bar with a clear left group (`main · UTF-8 · LF · Markdown`) and a right group (`Down 412 Mbps · Up 38 Mbps · Ping 9 ms`) separated by middle dots. | Flat `justify-content: space-between` container (`workbench.css:347-355`) scatters `statusItems` across the middle whenever multiple items render, and shows build info (`0.7.0 · darwin/arm64 · window 1`) by default (`App.tsx:28-39`). |
| Markdown and code surfaces | Fenced code blocks use `--kd-code-bg` with a crisp 1 px border and `6` to `8 px` rounded corners, generous padding, and complete syntax coloring. | `packages/editor-md/src/styles/markdown.css:10` maps `--kd-md-surface` to `--kd-surface-alt-bg` and never reads `--kd-code-bg` or `--kd-input-bg`. `<pre>` blocks have no border, GFM task checkboxes sit above task text, and HTML/function highlight rules are missing. |
| Terminal surfaces | Generous inner padding, `--kd-terminal-bg` on both local and SSH terminals, and theme-matched prompt accent (`--kd-terminal-accent`: green in Classic Dark/Light/Frost, gold in Kente Night/Dusk Glass/Emerald Glass). | Local terminals get only `4 px` padding (`workbench.css:279-283`). SSH tabs (`data-tab-kind='ssh'`) get `0 px` padding and `--kd-surface-bg` (`ssh.css:38-41`), leaving mismatched bands around xterm.js `[Likely]`. `--kd-terminal-accent` is never read in `packages/terminal/src/xterm-theme.ts`. |
| Brand mark integration | The Weave Tile logo (`docs/brand/boafodesk-logo.svg`, `boafodesk-logo-small.svg`, `boafodesk-logo-mono.svg`) represents Boafodesk across surfaces where appropriate. | Only `packages/editor-md/src/export/html.ts:9` imports `boafodesk-logo-small.svg`. The empty-workbench watermark, Settings page, and about info show no logo mark `[Verified]`. |
| Theme previews in Settings | Mini-window previews that capture each theme's character, including the Kente woven top band and glass translucency cues. | `apps/desktop/src/renderer/src/settings/settings-tab.ts:65-85` renders a generic three-line rectangle using solid colors only, with no woven band on Kente Night and no translucent chrome preview on glass themes. |
| Scrollbars and native controls | Clean dark/light themed scrollbars and native widgets matching each theme's accent. | `packages/ui/src/theme/theme.css` defines no scrollbar styling. Native checkboxes and `<progress>` controls in `netscan`, `speed`, `ssh`, and `transfer` omit `accent-color: var(--kd-accent)` and paint OS blue over gold and emerald themes `[Likely]`. |

## 3. Severity-ranked defect audit across all packages

### P0: Broken layouts and overlapping controls

#### 1. IP Scanner CSS class collision overlaps fields, labels, and buttons (`packages/netscan`)

- Root cause `[Verified]`: `packages/netscan/src/netscan.css` defines `.kd-netscan-row` twice. Lines 67 to 72 define it as a flex wrapper (`display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-end;`) used by every form bar, filter bar, OUI action bar, host action bar, compare bar, and modal action bar (`scanner-tab.ts:301, 347, 370, 732, 832`; `dialog.ts:64`). Lines 205 to 212 redefine `.kd-netscan-row` for virtualized grid rows (`position: absolute; left: 0; right: 0;`) inside `.kd-netscan { position: relative }` (line 16).
- Layout impact `[Verified]` / `[Likely]`: Because the later rule applies `position: absolute; left: 0; right: 0;` to every `.kd-netscan-row`, all form rows, filter/save/export rows, compare rows, and dialog action buttons collapse out of document flow and paint over adjacent labels, headings, and controls. Hovering form rows also triggers the grid row hover fill (`.kd-netscan-row:hover`, line 214).
- Additional IP Scanner layout bugs `[Verified]`:
  - `.kd-netscan-row-grid` (`netscan.css:190-197`) has six columns whose minimum widths sum to `700 px` (`130 + 120 + 140 + 100 + 90 + 120`), while `.kd-netscan-header` sits outside `.kd-netscan-scroller` (`results-table.ts:64-97`). When a pane is narrower than `700 px`, the body scrolls horizontally while the header stays fixed, misaligning columns `[Likely]`.
  - `.kd-netscan-overlay` (`netscan.css:308-317`) uses `z-index: 10`, below dockview (`--dv-overlay-z-index: 999`) and `.kd-menu` (`1000`), and lacks `overflow-y: auto` or dialog `max-height` for short windows.

#### 2. SSH Dynamic (SOCKS) forward fields never hide and overlay/form alignments break (`packages/ssh`)

- Root cause `[Verified]`: `packages/ssh/src/renderer/forwards.ts:84, 103-107` toggles `.hidden` on `destHost.wrap` and `destPort.wrap` (class `kd-ssh-field`). `packages/ssh/src/renderer/ssh.css:147-148` sets `.kd-ssh-field { display: flex; }`, overriding the user-agent `[hidden] { display: none; }` rule, while `ssh.css:85-88` scopes `[hidden] { display: none; }` only to `.kd-ssh-overlay` and `.kd-ssh-forwards`. Destination host and port remain visible when Dynamic (SOCKS) is selected.
- Related SSH layout defects `[Verified]`:
  - `.kd-ssh-field` sets `margin-bottom: 8px` (`ssh.css:151`), while sibling `Add forward` and `Remove` buttons inside `.kd-ssh-forward-form` and `.kd-ssh-row` (`align-items: flex-end`) have `margin-bottom: 0`, dropping buttons `8 px` below inputs `[Likely]`.
  - `<p class="kd-ssh-error">` in `forwards.ts:69, 100` sits inside `.kd-ssh-forward-form` with no `flex-basis: 100%` and default `<p>` margins, placing error text inline beside controls or shifting baselines `[Likely]`.
  - `.kd-ssh-forward-item` and `.kd-ssh-row` (`ssh-tab.ts:508-512`, `profile-editor.ts:212`) wrap a `<span>` and button with `align-items: flex-end` instead of `center` and omit `flex: 1; min-width: 0; overflow-wrap: anywhere` on the `<span>`.
  - `.kd-ssh-overlay` (`ssh.css:73-98`) sets `display: flex; align-items: center; overflow: auto;` without `margin: auto` on `.kd-ssh-panel`. On short panes, tall dialogs (`mismatchPanel` in `ssh-tab.ts:216-265`) clip above `scrollTop = 0` `[Likely]`.
  - `.kd-ssh-group` (`<fieldset>`, `ssh.css:242-246`) omits `min-width: 0`, preventing shrinking in narrow splits; `.kd-ssh-inline` (`ssh.css:248-255`) omits `min-width: 0` and `flex-shrink: 0` on the Browse button; `.kd-ssh-facts` (`ssh.css:126-140`) uses `max-content 1fr` instead of `max-content minmax(0, 1fr)`; `.kd-ssh-status` (`ssh.css:33-36`) lacks `min-width: 0` and ellipsis truncation; jump host inputs (`profile-editor.ts:165-173`) lack flex/width sizing.
  - In the sidebar (`sessions-view.ts:56-78, 137-170`, `ssh.css:257-300`), `.kd-ssh-tree` omits `flex: 1; min-height: 0` (so `.kd-sidebar-host` scrolls the toolbar away `[Likely]`), `.kd-ssh-twisty` lacks `flex-shrink: 0`, `.kd-ssh-item-name` and `.kd-ssh-item-detail` compete equally at `160` to `260 px` width, empty/error `<p>` tags lack horizontal padding, and five full-text toolbar buttons wrap onto 2 to 3 rows `[Likely]`.

#### 3. Markdown GFM task list checkboxes stack above task text (`packages/editor-md`)

- Root cause `[Verified]`: `packages/editor-md/src/styles/markdown.css:147-169` styles `.kd-markdown li[data-item-type='task']::before` as `display: inline-block; margin: 0 0.5em 0 -1.3em;` without `float`, `position: absolute`, or `display: flex` on the `<li>`, while ProseMirror/Milkdown renders block-level `<p>` inside `<li>`. CSS generates an anonymous inline block above `<p>`, placing the checkbox on its own line above the task text `[Likely]`.
- Related Markdown layout defects `[Verified]`:
  - `.kd-code-block` (`markdown.css:172-179`) omits `position: relative` (present on `.kd-math-block` at line 198), so `.kd-block-source` positions relative to `.kd-markdown` outside `.kd-md-scroller`, which can jump scroll when focusing a Mermaid block `[Likely]`.
  - `.kd-md-bar` (`markdown.css:241-251, 291-307`) omits `flex-wrap: wrap`, `.kd-md-bar-text` omits `min-width: 0`, and buttons omit `flex-shrink: 0; white-space: nowrap`.
  - `.kd-markdown table` (`markdown.css:128-137`) lacks `max-width: 100%` or a scroll wrapper, forcing wide tables to scroll the entire document `[Likely]`.
  - `.kd-image-placeholder` (`markdown.css:229-239`, `live/views.ts:272-292`) omits `max-width: 100%`, `flex-wrap: wrap`, and `overflow-wrap: anywhere`, pushing the allow button out of narrow panes on long URLs `[Likely]`.
  - `.kd-math-input` (`live/views.ts:175-182`, `markdown.css:201-211`) computes `input.size` once on selection, never updates during `input`, and lacks `max-width: 100%` and `box-sizing: border-box`.
  - Fixed `padding: 24px 32px` (`markdown.css:32, 337`) consumes over 20% of narrow `300 px` split panes.

#### 4. Code Editor `code.fontSize` inflates UI panels and close buttons collide (`packages/editor-code`)

- Root cause `[Verified]`: `packages/editor-code/src/code-tab.ts:218-220` applies `code.fontSize` (allowed range `6` to `72 px` in `settings.ts:16`) to `&` (`.cm-editor`), while `packages/editor-code/src/theme.ts:79` sets `font: 'inherit'` on `.cm-panel input, .cm-panel button, .cm-panel label`. Increasing editor font size inflates the Find/Replace panel, external-change bar, and tooltips `[Likely]`.
- Related Code Editor layout defects `[Verified]`:
  - `.cm-panel button[name=close]` (`theme.ts:87-97`) inherits `border: '1px solid var(--kd-button-border)'` and `padding: '2px 8px'`, inflating its hit box next to adjacent search controls `[Likely]`.
  - `.kd-code-bar` (`theme.ts:116-124`, `external-bar.ts:13-29`) lacks `flexWrap: 'wrap'`, `minWidth: '0'` on `.kd-code-bar-message`, and `flexShrink: '0'` on buttons.
  - `showError()` (`code-tab.ts:369-377`) renders inside `.kd-tab-host { overflow: hidden }` with no scroll or `overflow-wrap`.

#### 5. File Transfer column collisions, timestamp overflow, and pane collapse (`packages/transfer`)

- Root cause `[Verified]`: `packages/transfer/src/transfer.css:293-340` gives `.kd-transfer-col-size` (`6em`) and `.kd-transfer-col-modified` (`11em`) no `flex-shrink: 0` and no ellipsis truncation, while `packages/transfer/src/tab/file-pane.ts:254` writes `toLocaleString()` timestamps (`13` to `15em` wide) that inherit `white-space: nowrap` from `.kd-sftp-item`. `.kd-transfer-panes` locks at `grid-template-columns: 1fr 1fr`, squeezing columns until timestamps collide across cells `[Likely]`.
- Related Transfer layout defects `[Verified]`:
  - `.kd-transfer-columns` sits above `.kd-sftp-list { overflow: auto }` without `scrollbar-gutter: stable`, shifting header columns out of alignment whenever a vertical scrollbar appears `[Likely]`.
  - `.kd-transfer-panes` (`flex: 2; min-height: 0`) paired with `.kd-transfer-queue { min-height: 6em }` crushes file lists to `0 px` height on short split panes `[Likely]`.
  - In `packages/transfer/src/sftp-view.ts:183-194`, `ul.kd-sftp-transfers` has no `max-height` or `overflow-y: auto`, pushing the SFTP file tree off the bottom when multiple jobs exist `[Likely]`.
  - Quick Connect (`start-screen.ts:215-223`, `transfer.css:46-51`) uses `align-items: center`, centering the `Connect` button beside field labels instead of aligning with inputs (`flex-end`), and `.kd-transfer-field` lacks `min-width: 0` and flex basis.
  - Inline rename/path `.kd-sftp-input` (`transfer.css:70-80`) uses `flex: 1; min-width: 0` with no minimum `flex-basis`, collapsing to a few pixels beside long labels before wrapping `[Likely]`.
  - `.kd-transfer-job` (`queue-panel.ts:141-160`, `transfer.css:358-375`) inherits `white-space: nowrap` so error strings never wrap, lacks `align-items: center` and row dividers, and always mounts an empty `span.kd-sftp-size` for rate (adding ghost gaps).
  - `.kd-transfer-details` (`transfer.css:276-291`) uses `max-content 1fr` without `minmax(0, 1fr)`; `.kd-sftp-notice` and `.kd-sftp-transfer` stretch child buttons 100% wide; `dragleave` handlers (`sftp-view.ts:199-201`, `file-pane.ts:130-134`) clear drop state when moving over child nodes.

#### 6. Speed Dashboard collapsed rows, modal overflow, and chart crowding (`packages/speed`)

- Root cause `[Verified]`: `packages/speed/src/tab/network-panel.ts:24, 48-52` mounts `renameRow`, `meteredRow`, and `mergeRow` inside `.kd-speed-network-body`, which has no rule in `packages/speed/src/speed.css`. The three rows stack with `0 px` gap between them `[Likely]`.
- Related Speed layout defects `[Verified]`:
  - `.kd-speed-row` (`speed.css:62-67`) uses `align-items: flex-end` and puts error `<div>` containers inside the row (`network-panel.ts:63, 85, 100, 112-117, 133, 159`), placing errors inline beside buttons and dropping the metered mode span to the bottom edge of the select `[Likely]`.
  - `.kd-speed-ranges` (`speed.css:148-151`) lacks `flex-wrap: wrap`; `.kd-speed-form` (`speed.css:76-80`) uses `minmax(240px, 1fr)` instead of `minmax(min(240px, 100%), 1fr)` and mixes tall `.kd-speed-field` blocks with single-line checkboxes under `align-items: stretch`; selects and inputs lack `width: 100%; max-width: 100%; box-sizing: border-box`; `.kd-speed-muted` and `.kd-speed-error` lack `overflow-wrap: anywhere`.
  - `.kd-speed-overlay` (`speed.css:203-221`) uses `z-index: 10` and omits vertical scroll, `max-height`, and `overflow-wrap: anywhere`.
  - `uplot-plot.ts:12-55` falls back to `width: host.clientWidth || 600` (forcing `600 px` when hidden), `dashboard-tab.ts:697-726` observes `this.root` instead of the chart host, `.kd-speed-chart` omits `overflow: hidden; min-width: 0`, and dual y-axes (Mbps and ms) lack `size`, `labelSize`, or `labelGap`, crowding narrow charts `[Likely]`.

#### 7. Modal clipping on short viewports in Terminal and Vault (`packages/terminal`, `packages/vault`)

- `packages/terminal/src/view.ts:178-226`: `askToPaste` uses `position: absolute; inset: 0;` with no `overflow: auto`, `maxHeight`, or flex shrinking on `<pre>` (`maxHeight: 160px`), inside `.kd-tab-host { overflow: hidden }` (`workbench.css:262`). On split terminals under roughly `280 px` tall, Cancel and Paste clip below the pane `[Likely]`. `askToPaste` also sets `zIndex: '10'` inside `.kd-ssh-screen` (`position: relative; z-index: auto`), painting over sibling `.kd-ssh-overlay` (`z-index: auto`) `[Likely]`.
- `packages/vault/src/password-dialog.css:3-29, 46-53, 74-79`: `.kd-vault-backdrop` sets `align-items: flex-start; padding-top: 12vh;` without `overflow-y: auto` or bottom padding, and `.kd-vault-dialog` omits `max-height` and `overflow-y: auto`. The three-field `vault.changePassword` dialog clips off-screen on short windows `[Likely]`. `.kd-vault-buttons` lacks `flex-wrap: wrap`, and `.kd-vault-input` lacks `box-sizing: border-box; min-width: 0`.

#### 8. Uncapped sidebar nesting and narrow-sidebar cramping (`packages/files`, `packages/search`, `packages/workspace`)

- `packages/files/src/file-tree.css:61-68, 86-88` and `packages/workspace/src/outline-view.ts:139`: Indentation (`depth * 14 px` in Files, `(level - 1) * 12 px` in Outline) has no upper cap. Combined with `overflow: hidden; text-overflow: ellipsis;` and no `title` tooltip, deeply nested items inside a `160 px` sidebar collapse to unreadable slivers with no horizontal scroll `[Likely]`.
- `packages/search/src/search.css:14-18, 32-40, 99-148`: `.kd-search-row` omits `flex-wrap: wrap` and `.kd-search-button` omits `flex-shrink: 0; white-space: nowrap`, squeezing query and replace inputs at `160 px` sidebar width `[Likely]`. `.kd-search-row-item` uses `white-space: pre`, `.kd-search-file` omits `min-width: 0; overflow: hidden; text-overflow: ellipsis`, and `.kd-search-count` and `.kd-search-line` omit `flex-shrink: 0`.
- Both `file-tree.css:51-55` and `search.css:93-97` create nested `overflow: auto` containers inside `.kd-sidebar-host { overflow: auto }` (`workbench.css:106`).

### P1: Theming, glass fidelity, and WCAG contrast defects

1. Missing `backdrop-filter` on translucent popups `[Verified]`: `.kd-menu`, `.kd-quickpick` (when transparent), and CodeMirror `.cm-tooltip` (`packages/editor-code/src/theme.ts:107-111`) use translucent `--kd-menu-bg` (`72%` to `78%` alpha in Dusk, Frost, and Emerald Glass) with zero `backdrop-filter` blur, letting editor text bleed sharply behind menu text `[Likely]`.
2. Translucent `--kd-menu-bg` on opaque modal dialogs `[Verified]`: `packages/terminal/src/view.ts:199` (`askToPaste`) and `packages/vault/src/password-dialog.css:22` (`.kd-vault-dialog`) paint with `--kd-menu-bg`, violating `packages/ui/src/theme/tokens.ts:6-8` ("Surfaces (editors, terminal, dialogs) stay opaque in every theme").
3. Incorrect surface, input, and border token mappings `[Verified]`:
   - `packages/ssh/src/renderer/ssh.css:4-7, 90-98, 158-194`: Inputs and selects use `--kd-surface-bg` and `--kd-border` (`1.25:1` to `1.81:1` contrast, failing WCAG 1.4.11 `3:1` in all six themes). Panels and secondary buttons both use `--kd-button-bg` with `--kd-border` (`1.06:1` in Classic Dark).
   - `packages/transfer/src/transfer.css:4, 6, 59-86, 251-269`: Inputs, buttons, notices, and prompts share `--kd-button-bg` and `--kd-border` (`< 3:1` contrast). On changed-certificate prompts, `.kd-transfer-prompt` follows `.kd-transfer-warning` with equal `(0,1,0)` specificity and erases the warning border, while `.kd-transfer-warning` sets `color: var(--kd-sftp-warning)` and leaks warning text onto `color: inherit` buttons.
   - `packages/speed/src/speed.css:5, 7, 57-58, 105-139, 214-221`: Section cards, dialogs, and secondary buttons all share `--kd-button-bg`. Borders and uPlot gridlines use heavy `--kd-input-border` instead of `--kd-border`. `.kd-speed-primary:hover:not(:disabled)` applies `filter: brightness(1.15)` to `--kd-accent`, lowering Classic Light white-on-accent contrast below WCAG AA `4.5:1` `[Likely]`. uPlot `.u-select`, `.u-cursor-x`, `.u-cursor-y`, and `ticks.stroke` retain hardcoded dark-on-light defaults (`uplot-plot.ts:8-45`, `speed.css:182-189`).
4. Low-contrast selected list rows `[Verified]`: `packages/ssh/src/renderer/ssh.css:281-300` leaves `.kd-ssh-item-detail` and `.kd-ssh-twisty` at `--kd-text-muted` over `--kd-selection-bg` (`4.37:1` in Classic Dark and `4.45:1` in Emerald Glass, failing AA `4.5:1`). `packages/transfer/src/transfer.css:158` overrides `.kd-sftp-size` to `inherit` when selected but leaves `.kd-sftp-error` at `--kd-danger` over `--kd-selection-bg`.
5. Terminal theming gaps `[Verified]`: `.kd-ssh-screen` (`ssh.css:38-41`) lacks `padding: 4px` and `background: var(--kd-terminal-bg)` (which `workbench.css:279-283` applies only to `[data-tab-kind='terminal']`). `packages/terminal/src/xterm-theme.ts:30-87` ignores `--kd-terminal-accent` and `data-contrast='high'` (`DARK_ANSI.black` `#3b3f46` yields `1.77:1` to `1.84:1` contrast in dark themes), omits `selectionForeground` and `selectionInactiveBackground`, and reads inline `root.style.colorScheme` instead of `getComputedStyle`.
6. Markdown theming defects `[Verified]`:
   - `packages/editor-md/src/live/views.ts:221-253` and `live/mermaid.ts:65-75` never re-render Mermaid SVGs when switching between light and dark themes.
   - `packages/editor-md/src/live/views.ts:16-32` calls `katex.render` without `errorColor: 'var(--kd-md-error)'`, leaving parse errors in KaTeX's default `#cc0000` (`~2.7` to `3.0:1` on dark themes `[Likely]`).
   - `packages/editor-md/src/styles/markdown.css:10, 355-426` omits `--kd-code-bg`, `--kd-input-bg`, `.tok-tagName`, `.tok-angleBracket`, and function token styles, and uses `--kd-md-accent` (`--kd-link`) instead of `--kd-focus-ring` on focus outlines (line 259).
   - `packages/editor-md/src/theme-css.ts:137-139` scopes user CSS to `@scope (.kd-markdown)` without excluding `.kd-md-bar` and `.kd-md-error`, allowing user styles to break internal warning bars.
7. Indistinguishable active search match in CodeMirror `[Verified]`: `packages/editor-code/src/theme.ts:102-106` highlights `.cm-searchMatch` with `--kd-mark-bg` and `.cm-searchMatch-selected` with `--kd-selection-bg` (`#5c4a12` vs `#4d3d12` in Classic Dark, `#5c4510` vs `#4d3b12` in Kente Night, `#fbe3a1` vs `#f5dfa8` in Classic Light), with no distinct outline or border.
8. Search Include/Exclude inputs styled as muted hints `[Verified]`: `packages/search/src/find-view.ts:164-165` wraps `includeInput` and `excludeInput` inside `<div class="kd-search-label">`, and `search.css:65-71` styles `.kd-search-label` as `font-size: 12px; color: var(--kd-text-muted);` while `.kd-search-input` inherits font and color. Typed globs look smaller and dimmed compared to Query and Replace.
9. Opaque sidebar highlights and unbacked warnings on glass chrome `[Verified]`: Files (`file-tree.css:90-96`), Search (`search.css:113-115, 156-163`), Outline (`workbench.css:143-145`), SSH Sessions (`ssh.css:257-299`), and SFTP (`transfer.css:1-19`) paint opaque `--kd-button-hover-bg`, `--kd-selection-bg`, and `--kd-border` inside translucent `--kd-chrome-bg` sidebars. `.kd-search-problems` paints `--kd-warning` text directly on translucent glass chrome without `--kd-warning-bg`.

### P2: Visual polish and component consistency

- Cross-package button, input, and banner inconsistencies `[Verified]`:
  - Primary button styling is missing in `packages/transfer` and `packages/terminal` (`askToPaste`).
  - Primary hover states have no color delta in `packages/ssh` (`ssh.css:179-184`), `packages/vault` (`password-dialog.css:100-105`), and pressed `packages/search` toggle buttons (`search.css:46-51`).
  - Dialog button order conflicts: `packages/ssh/src/renderer/prompt-form.ts:146` places Primary on the left and Cancel on the right, whereas `ssh-tab.ts:262`, `password-dialog.ts:96`, `terminal/src/view.ts:248`, `netscan/src/tab/dialog.ts:64`, and `speed/src/tab/dialog.ts:39` put Cancel or Secondary on the left and Primary on the right.
  - Missing `[aria-invalid='true']` error borders in `speed.css` and `transfer.css`; missing `:disabled` input styles in `password-dialog.css` and `editor-code/src/theme.ts`; missing `accent-color: var(--kd-accent)` on checkboxes and `<progress>` in `netscan.css`, `speed.css`, `ssh.css`, and `transfer.css`; inline DOM style objects in `terminal/src/view.ts`, `editor-code/src/code-tab.ts`, `editor-md/src/tab-kind.ts`, and `UpdateNotice.tsx`.
- Editors `[Verified]`:
  - `packages/editor-md` has no loading state (`tab-kind.ts:155-165`), no checkmark glyph on checked task items (`markdown.css:166-169`), no font-size scale for `h4` to `h6` (`markdown.css:54-79`), mismatched `.kd-md-bar` button sizing (`14.4 px` in surface vs `11.7 px` in bar), no Close tab button on deleted-file banners (`tab-kind.ts:533-539`), no `prefers-reduced-motion` guard on focus mode (`markdown.css:284-288`), no in-file Find (`@codemirror/search`) in Source mode (`source/source-editor.ts:184-201`), dead `.cm-cursor` and `.cm-selectionBackground` CSS (`markdown.css:341-348`), and inconsistent external-change banner padding/borders vs `.kd-code-bar`.
  - `packages/editor-code` renders unstyled loading text (`code-tab.ts:500-504`) and uses identical selection color whether focused or unfocused (`theme.ts:57-58`).
- Sidebars (`files`, `search`, `outline`, `ssh`, `transfer`) `[Verified]`:
  - Search lacks visual expand/collapse chevrons on file groups (`find-view.ts:408-425`), renders duplicate "Open a folder" messages (`find-view.ts:146-151, 289-292`), reserves blank `.kd-search-status` height when empty (`search.css:73-76`), uses proportional font for code previews, omits `tabular-nums` on line numbers, and lacks `title` tooltips and active row selection states.
  - Files lacks a bottom toolbar border (`file-tree.css:8-13`), wraps its long `"Remove project folder"` label without showing which root folder will be removed, uses tight `~20 px` row targets, and shows no empty-folder label (`file-tree.ts:256-265`).
  - Outline ignores `symbol.kind` (`heading`, `function`, `class`, `variable`, `other` in `contracts/src/workbench.ts:134-140`), shows no selected symbol state, and leaves empty-outline focus outline hugging only `<p>` (`outline-view.ts:76-86`).
  - SSH Sessions shows no connected/idle dot indicators and uses plain lowercase status text in `.kd-ssh-status` (`strings.ts:14-18` vs capitalized notices at lines 21-24).
- Speed, Transfer, Vault, and Netscan `[Verified]`:
  - Speed active range buttons toggle `font-weight: 700` without reserving width (causing horizontal jitter `[Likely]`), metrics lack card framing and distinct label hierarchy, the Live chart shows no visible empty-state text, load failures write to muted `exportStatus` mid-page, LibreSpeed URL input lacks placeholder and explicit Save button, and schedule clauses join with bare spaces (`dashboard-tab.ts:586-604`).
  - Transfer defines `.kd-transfer-job-queued/running/paused/done/error/cancelled` classes (`queue-panel.ts:147, 153-160`) with zero CSS rules in `transfer.css`, leaves empty folders blank with no loading cue, repeats full site names four times per Saved target row (`start-screen.ts:142-155`), lacks file/folder icons and `tabular-nums`, appends trailing `/` to symlinks in `FilePane` (`file-pane.ts:45-46`) but not `SftpView`, and leaves connecting/lost screens unpadded.
  - Vault stacks all labels, inputs, and errors as direct flex children with nearly equal spacing (`password-dialog.css:14-18, 42-44`), provides no show/hide password toggle or visible busy spinner, and puts full file paths inside QuickPick `label` instead of `detail` (`import-command.ts:57-75`).
  - Netscan lacks tabular numeric alignment on RTT and MAC columns, sticky synced grid header, and visual separation between scan setup, progress, hosts, details, and saved/compare sections.

### P3: Accessibility, focus management, and keyboard ergonomics

- Broken or leaky modal focus traps `[Verified]`:
  - `packages/vault/src/password-dialog.ts:106-190`: `keydown` binds to `form` rather than `backdrop`/`document`. Calling `setBusy(true)` disables focused controls so focus drops to `document.body`; on async rejection (`lines 185-189`), focus is never restored, breaking Escape and Tab trapping. `showError()` sets `aria-invalid="true"` on every input in multi-field dialogs (`vault.changePassword`), and repeated triggers can stack duplicate modals at `z-index: 2100`.
  - `packages/speed/src/tab/dialog.ts:21-68`: `keydown` binds to `dialog` instead of `overlay`/`document`, so clicking the backdrop breaks Escape and Tab trapping, and `previous?.focus()` skips `isConnected`.
  - `packages/terminal/src/view.ts:190-276`: `askToPaste` focuses the destructive `Paste` button instead of `Cancel`, leaves the `<pre>` preview unreachable by keyboard, uses a `<div>` title instead of `<h2>`, and listens on `overlay` only.
  - `packages/ssh/src/renderer/prompt-form.ts:61-67, 149-170` and `ssh-tab.ts:218-222`: `createPromptForm` and `mismatchPanel` omit `aria-modal="true"` and focus trapping; `mismatchPanel` lacks `aria-describedby`; Escape on `host-key-unknown` sends `cancel` instead of `host-key: accept: false`.
- Mid-interaction DOM replacement drops focus and clicks `[Verified]`:
  - `packages/transfer/src/tab/queue-panel.ts:85-92` and `sftp-view.ts:629-654` replace list children on every progress event, dropping mouse clicks between `mousedown` and `mouseup` and interrupting screen readers `[Likely]`.
  - `packages/ssh/src/renderer/profile-editor.ts:258, 331` (`buildForm()`), `sessions-view.ts:133`, and `packages/speed/src/tab/network-panel.ts:48-52, 162-175` call `replaceChildren()` without restoring focus to the active button or row.
- Missing editor focus indicators and `Tab` traps `[Verified]`:
  - `packages/editor-md/src/styles/markdown.css:43-52, 321-323` disables outlines on `.ProseMirror:focus-visible` and `.cm-editor.cm-focused`.
  - Both CodeMirror instances (`editor-code/src/code-tab.ts:262`, `editor-md/src/source/source-editor.ts:186`) bind `indentWithTab` with no keyboard escape hatch.
- Clipped focus rings in scroll containers `[Verified]`: `search.css:58-63` and `transfer.css:101-107, 203-209` use positive `outline-offset: 1px` inside zero-padded `overflow: auto` containers, clipping outlines on all edges `[Likely]`.
- Remaining ARIA and keyboard gaps `[Verified]`:
  - `packages/speed`: Duplicate hardcoded heading IDs (`dashboard-tab.ts:316-317, 343-344`, `network-panel.ts:27-28`, `settings-panel.ts:43-44`); `role="img"` wrapping interactive uPlot legend (`dashboard-tab.ts:262-270`); missing `aria-describedby` on `this.url`; deprecated `clip: rect(0 0 0 0)` (`speed.css:198`).
  - `packages/ssh`: `.kd-ssh-hint` unlinked from `aria-describedby`; `errorSlots.get('jumpHosts')` marks jump host #1 invalid (`profile-editor.ts:94-95, 192-194`); `forwards.ts` omits `aria-invalid` and focus-on-error; `SessionsView` folders need double-click to toggle and ignore `Space`; `role="toolbar"` lacks Left/Right arrow navigation.
  - `packages/transfer`: `QueuePanel` ignores `event.shiftKey` on click, lacks `Ctrl/Cmd+A` and anchor tracking, embeds `<h2>` and status inside `role="toolbar"`, and leaves buttons enabled when empty; `SftpView` empty listbox lacks `tabIndex="0"`, making `Backspace` unreachable; `FilePane` and `QueuePanel` concatenate spans without whitespace or `aria-label`; `SftpView` appends `"modified "` when `mtimeMs === 0`; `Ctrl+A` handlers check lowercase `'a'` only; closing `editSite()` drops focus; `remote.focus()` no-ops when hidden.
  - `packages/files`, `packages/search`, `packages/workspace`: `files` `role="toolbar"` lacks arrow navigation; `search` tree rows omit `aria-setsize` and `aria-posinset` and `include/exclude/replace` inputs ignore `Enter`; `outline-view.ts` retains stale `this.focused` index across tab switches and omits `ArrowRight` and type-ahead.

## 4. Shared UI foundation in `packages/ui`

To eliminate drift across the seven UI packages without adding third-party UI frameworks or GPL dependencies, expand `packages/ui` with four lightweight building blocks imported once by the desktop renderer:

1. Backward-compatible theme token additions (`packages/ui/src/theme/tokens.ts`, `themes.ts`, `themes.test.ts`):
   - Add chrome and tab interaction tokens: `chrome-hover-bg`, `chrome-active-bg`, `tab-hover-bg`, `tab-badge-bg`, `tab-badge-text`.
   - Add surface and scrollbar tokens: `surface-elevated-bg`, `accent-hover`, `scrollbar-thumb`, `scrollbar-thumb-hover`.
   - Keep every existing `--kd-*` token intact and enforce WCAG contrast in `themes.test.ts` (including `accent-hover` with `on-accent`, `tab-badge-text` on `tab-badge-bg`, and `text-muted` on `selection-bg` so selected SSH and Transfer rows pass 4.5:1 AA).
   - Define shared spacing, radius, and z-index variables in `packages/ui/src/theme/theme.css`: `--kd-radius-sm: 4px`, `--kd-radius-md: 6px`, `--kd-radius-lg: 10px`, `--kd-z-panel-overlay: 500`, `--kd-z-menu: 1000`, `--kd-z-quickpick: 2000`, `--kd-z-modal: 2200`, thin themed scrollbars (`scrollbar-width: thin` and `::-webkit-scrollbar`), and `html[data-glass='on']` backdrop blur rules (`backdrop-filter: blur(18px) saturate(140%)`) for `.kd-menu`, `.kd-quickpick`, and `.cm-tooltip`.
2. Shared primitives stylesheet (`packages/ui/src/components/primitives.css`):
   - Provide standard classes: `.kd-btn`, `.kd-btn-primary`, `.kd-btn-danger`, `.kd-btn-ghost`, `.kd-input`, `.kd-select`, `.kd-checkbox`, `.kd-progress`, `.kd-field`, `.kd-card`, `.kd-banner`, `.kd-badge`, `.kd-status-dot`, `.kd-empty-state`, `.kd-dialog-backdrop`, `.kd-dialog`.
   - Enforce `--kd-input-bg` and `--kd-input-border` on inputs/selects, `--kd-button-bg` and `--kd-button-border` on secondary buttons, `--kd-surface-alt-bg` and `--kd-border` on cards, `accent-color: var(--kd-accent)` on checkboxes and progress bars, `[aria-invalid='true']` error borders, `[hidden] { display: none !important }` on flex/grid utilities, `outline-offset: -2px` inside scrollable lists, and Cancel-left / Primary-right action bars.
3. Shared accessible modal helper (`packages/ui/src/components/modal.ts`):
   - Replace the separate dialog implementations in `packages/netscan/src/tab/dialog.ts`, `packages/speed/src/tab/dialog.ts`, `packages/terminal/src/view.ts`, and `packages/vault/src/password-dialog.ts` (and share focus-trap/scroll helpers with `packages/ssh` overlays).
   - Enforce opaque `--kd-surface-bg` with `0 8px 24px var(--kd-shadow)`, `aria-modal="true"`, `document`-level `Escape` and `Tab`/`Shift+Tab` trapping, scrollable backdrop (`overflow-y: auto; padding: 16px` with `margin: auto` on the dialog), single-active modal guard, busy-state focus preservation, and `previous?.isConnected` check on close.
4. Minimal original SVG icon set (`packages/ui/src/icons/`):
   - Author clean 16 px stroke SVG icons in-house (Apache-2.0 clean, zero icon-font downloads) for activity bar views (Files, Search, Sessions, SFTP, Outline), disclosure chevrons, tab close/all-tabs, file/folder/symlink indicators, symbol kinds, and connection status dots.

## 5. Phased implementation plan (v0.7.1 hotfixes and M5.5 UI polish)

This plan follows the repository workflow in `docs/development-plan.md` section 8 (contract commit first, isolated worktrees per stream, integration merge for E2E verification, PRs to `milestone/m5.5`, then to `main`). Phase 1 ships first as a `v0.7.1` patch release so IP Scanner and broken layouts land immediately, followed by milestone `M5.5` for Phases 2 to 4.

### Phase 1 (v0.7.1): Foundation and P0 layout hotfixes

Single branch cut from `main` (because it modifies shared `packages/ui` contracts and unblocks parallel stream work):

1. Land `packages/ui` token additions, `themes.test.ts` contrast assertions, `theme.css` scrollbars and glass `backdrop-filter`, `primitives.css`, `modal.ts`, and `icons/`.
2. Fix all P0 layout breaks so no controls overlap or clip:
   - `packages/netscan`: Rename `.kd-netscan-row` on layout bars to `.kd-netscan-controls` and grid rows to `.kd-netscan-grid-row` (`netscan.css`, `scanner-tab.ts`, `results-table.ts`, `dialog.ts`), move `.kd-netscan-header` inside a horizontal scroll wrapper with `.kd-netscan-scroller` so header and rows stay aligned, and raise `.kd-netscan-overlay` to `--kd-z-modal`.
   - `packages/ssh`: Add `[hidden] { display: none !important; }` to `.kd-ssh-field` so Dynamic (SOCKS) hides destination fields, align form buttons and full-width error rows, add `margin: auto` on `.kd-ssh-panel`, and add `min-width: 0` on fieldsets, facts grids, and status text.
   - `packages/editor-md`: Fix GFM task list checkbox alignment with `<p>`, add `position: relative` on `.kd-code-block`, wrap `.kd-md-bar` and `.kd-image-placeholder`, constrain wide tables, and clamp horizontal padding on narrow panes.
   - `packages/editor-code`: Scope `code.fontSize` to `.cm-scroller` (keeping `.cm-panel` and `.cm-tooltip` at `13 px`), fix `.cm-panel button[name=close]`, wrap `.kd-code-bar`, and make load errors scrollable.
   - `packages/transfer`: Add `flex-shrink: 0` and ellipsis on Size/Modified columns, shorten modified timestamp format (full timestamp in `title`), add `scrollbar-gutter: stable`, fix Quick Connect `align-items: flex-end`, add `min-width: 0` and `flex-basis` on inline inputs, allow wrapping on queue errors, cap `.kd-sftp-transfers` height, and stack `.kd-transfer-panes` or add a splitter below `720 px`.
   - `packages/speed`: Add `.kd-speed-network-body` vertical spacing, move row errors full-width below rows, wrap `.kd-speed-ranges`, separate checkbox rows from `.kd-speed-form`, fix `uplot-plot.ts` host observer and narrow dual y-axes, and make modal overlays scrollable.
   - `packages/terminal` and `packages/vault`: Move `askToPaste` and `password-dialog` onto `packages/ui` `modal.ts`, fixing short-window clipping and `z-index` collision inside SSH tabs.
   - `packages/files`, `packages/search`, `packages/workspace`: Cap indentation depth with `title` tooltips, wrap `.kd-search-row`, fix `.kd-search-file` ellipsis, and remove nested scroll traps inside `.kd-sidebar-host`.

### Phase 2 (M5.5): Workbench chrome, tabs, menus, and theme sample parity

Dedicated stream touching `apps/desktop` and `packages/workspace`:

1. Window titlebar and Kente band:
   - Update `WindowManager` and `WorkbenchController` so the window title tracks `<active tab title> · Boafodesk`.
   - Use an integrated window titlebar (`titleBarStyle: 'hiddenInset'` on macOS, `titleBarOverlay` on Windows, native fallback on Linux) with a draggable titlebar strip displaying the centered `<active tab> · Boafodesk` title and theme label, and keep the Kente Night 4 px woven strip cleanly aligned below it.
2. Compact top launcher bar:
   - Condense `.kd-toolbar` into a compact icon-plus-label launcher bar with `flex-wrap: wrap` and subtle ghost styling while preserving the exact accessible names (`New Markdown tab`, `New code tab`, `SSH: Quick connect`, `Open settings`, `New Terminal`, and dynamic tab kinds) so existing E2E selectors keep passing.
3. Tab pills and badges:
   - Update `.kd-dockview-theme` and `TabHeader` (`Workbench.tsx`, `workbench.css`) to render rounded `6 px` tab pills with `4 px` spacing, `16 px` / `11 px` uppercase kind/extension badges (`MD`, `TS`, `>_`, `SSH`, `SFTP`, `NET`, `IP`, `SET`, `TXT`) filled with `--kd-accent` / `--kd-on-accent` on the active tab, the 2 px bottom accent indicator, and a per-tab `⋮` button revealed on tab hover / focus-within (keeping right-click and `Shift+F10` always active).
4. Menus and QuickPick parity:
   - Restyle `.kd-menu` (`PopupMenu.tsx`) and `.kd-quickpick` (`QuickPick.tsx`) with `8` to `10 px` radius, transparent resting items, accent hover/selected highlight with `--kd-on-accent` text, optional right-aligned shortcut column, and frosted `backdrop-filter` in glass themes.
5. Activity bar, sidebar resizer, status bar, and brand marks:
   - Replace vertical rotated text in `ActivityBar` (`Sidebar.tsx`) with 16 px SVG icons from `packages/ui/src/icons/` plus accessible `aria-label` and `title`.
   - Render `.kd-sidebar-resizer` as a 1 px visible hairline using `--kd-chrome-border` with a 4 px transparent hit area.
   - Group `.kd-statusbar` into left active tab metadata and right optional live Speed throughput items with `·` separators, moving build/platform debug info into Settings / About.
   - Render the Weave Tile SVG (`docs/brand/boafodesk-logo.svg`) in `.kd-watermark` and the Settings header, and upgrade `settings-tab.ts` `preview()` cards to show the Kente band, glass transparency cue, sidebar/terminal contrast, and active tab pill.

### Phase 3 (M5.5): Per-package UI polish and accessibility (3 parallel streams)

Run three independent worktree streams after Phase 1 lands:

- Stream A (Editors, Files, Search, Outline):
  - `packages/editor-md`: Watch theme attribute changes to re-render Mermaid SVGs; pass `errorColor: 'var(--kd-md-error)'` to KaTeX; map code/inputs to `--kd-code-bg` and `--kd-input-bg`; add `.tok-tagName`, `.tok-angleBracket`, and function syntax colors; exclude `.kd-md-bar` and `.kd-md-error` in `theme-css.ts` `@scope`; restore focus outlines with `--kd-focus-ring`; add loading indicator, checked-task checkmark glyph, `h4` to `h6` sizes, Close tab button on deleted-file bar, `prefers-reduced-motion` guard, and Source mode search extension; remove dead `.cm-cursor`/`.cm-selectionBackground` rules; add a `Tab` escape toggle (`Esc` then `Tab` or `Ctrl+M` toggle) in CodeMirror.
  - `packages/editor-code`: Differentiate `.cm-searchMatch-selected` with a 2 px `--kd-accent` outline and `--kd-selection-bg`; dim unfocused selections; add frosted blur and shadow to `.cm-tooltip`; unify external-change banner styling with Markdown; style `.cm-panel button:disabled` and loading state.
  - `packages/files`, `packages/search`, `packages/workspace/src/outline-view.ts`: Switch sidebar row hover/active states to `--kd-chrome-hover-bg` / `--kd-chrome-active-bg` and dividers to `--kd-chrome-border`; fix `.kd-search-label` so Include/Exclude inputs render in `13 px` `--kd-text`; add disclosure chevrons, monospace match previews, `tabular-nums` line numbers, `aria-setsize`/`aria-posinset`, and `Enter` submit in Search; deduplicate Search "Open a folder" notice and back `.kd-search-problems` with `--kd-warning-bg`; add toolbar divider, compact root-named remove action, empty-folder state, and `role="toolbar"` arrow navigation in Files; render `symbol.kind` icons, active highlight, `ArrowRight`, type-ahead, and tab-switch focus reset in Outline.
- Stream B (Terminal, SSH, Vault):
  - `packages/terminal`: Wire `--kd-terminal-accent` and `data-contrast='high'` into `xterm-theme.ts` (replacing low-contrast `DARK_ANSI.black` under high contrast and reading `getComputedStyle` fallback for `colorScheme`); apply `padding: 8px` around terminals; migrate `askToPaste` to `packages/ui` `modal.ts` with `Cancel` focused by default and keyboard-scrollable `<pre>` preview.
  - `packages/ssh`: Apply `background: var(--kd-terminal-bg)` and padding to `.kd-ssh-screen`; switch inputs, panels, and buttons to `--kd-input-bg`, `--kd-input-border`, `--kd-surface-bg`, and `--kd-button-border`; fix selected muted text contrast; style primary hover and checkbox `accent-color`; add connected/idle status dots and SVG chevrons in `SessionsView`; standardize capitalized status badges in `.kd-ssh-status`; flip `prompt-form.ts` buttons to Cancel left / Primary right; add `aria-modal="true"`, focus trapping, linked `.kd-ssh-hint` `aria-describedby`, jump-host error cleanup, single-click folder toggle + `Space`, toolbar arrow keys, and focus preservation across `ProfileEditor.saveProfile()` and `SessionsView.render()`.
  - `packages/vault`: Use `packages/ui` `modal.ts` with opaque `--kd-surface-bg`, working `backdrop`/`document` Escape and Tab trap, busy-state spinner and focus recovery on rejection, per-field `aria-invalid`, field-wrapper spacing, show/hide password toggle, and QuickPick `detail` for config paths in `import-command.ts`.
- Stream C (Speed Dashboard, File Transfer, IP Scanner):
  - `packages/speed`: Adopt `primitives.css` and `modal.ts`; fix section/dialog/input/button tokens, Classic Light primary hover contrast, and uPlot gridline/tick/crosshair/selection colors; frame metric cards with `tabular-nums` and non-jittering range buttons; add visible Live chart empty state, top-level error banner, LibreSpeed URL placeholder + Save button, and punctuated schedule summary; fix `aria-describedby` on URL input, `role="img"` wrapping the interactive uPlot legend, unique heading IDs via `uniqueId()`, and `NetworkPanel` focus preservation on `replaceChildren()`.
  - `packages/transfer`: Adopt `primitives.css`; fix `.kd-transfer-warning` border cascade and button text color leak; add primary button styling and semantic colors for `.kd-transfer-job-*` states; update progress rows in place instead of calling `replaceChildren()` on every progress tick; add empty-folder and loading states, file/folder icons, consistent symlink display, concise saved-site action labels with `aria-label`, `tabular-nums`, and `outline-offset: -2px` focus rings; fix `QueuePanel` Shift-range selection, `Ctrl/Cmd+A`, button disabled states, and toolbar semantics; fix `SftpView` empty-listbox focus, `mtimeMs === 0` string, `editSite()` focus return, and `remote.focus()`.
  - `packages/netscan`: Complete adoption of `primitives.css` and `modal.ts`; polish scan summary badges, sticky synced grid header, `tabular-nums` on IP/MAC/RTT columns, clear section hierarchy, and `accent-color` on checkboxes and `<progress>`.

### Phase 4 (M5.5): Visual, geometry, and theme regression verification

1. Add a Playwright layout-integrity helper (`apps/desktop/e2e/layout-checks.ts`) that verifies in a live window:
   - Zero bounding-box overlap between sibling form controls, labels, buttons, and section containers.
   - Zero horizontal overflow (`scrollWidth <= clientWidth + 1`) at both `1280x800` and `640x480`.
   - Every open `[aria-modal="true"]` dialog keeps its action buttons reachable inside the viewport and traps focus on `Tab` and `Escape`.
2. Extend `apps/desktop/e2e/m4.6-themes.spec.ts` to run both axe and `layout-checks.ts` across all eight tab kinds (Markdown, Code, Terminal, SSH, Transfer, Speed, IP Scanner, Settings) and representative modal dialogs in all six themes (solid and high contrast).
3. Add a Playwright screenshot capture script (`apps/desktop/e2e/visual-capture.ts`, run via an explicit `pnpm` script) that saves rendered PNGs of a multi-tab workspace in all six themes to a gitignored output folder for side-by-side comparison against the approved theme samples.
4. Measure cold-start time against the 15% regression budget in `docs/development-plan.md` section 7.

## 6. Verification and acceptance criteria

Before any M5.5 branch merges, all existing repo checks and the new UI checks must pass:

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm license-check
pnpm name-check
pnpm test:e2e
```

Concrete UI acceptance gates:

1. IP Scanner (`m5-scanner.spec.ts` plus layout assertions): zero overlapping fields, labels, or buttons and zero clipped controls at `1280x800` and `640x480`; grid header and rows stay column-aligned during horizontal scroll.
2. Contrast and themes (`themes.test.ts` and `m4.6-themes.spec.ts`): zero axe violations across all eight tab kinds in all six themes (solid and high contrast), including selected SSH sessions, selected transfer jobs, KaTeX errors, and active CodeMirror search matches.
3. Glass themes: `.kd-menu`, `.kd-quickpick`, and `.cm-tooltip` render with frosted `backdrop-filter` blur; all modal dialogs (`askToPaste`, Vault password, Speed confirm, Netscan save/delete, SSH prompts) remain opaque (`--kd-surface-bg`); sidebars use translucent `--kd-chrome-hover-bg`, `--kd-chrome-active-bg`, and `--kd-chrome-border`.
4. Focus and keyboard flows: every modal traps `Tab`/`Shift+Tab`, dismisses on `Escape` even after clicking the backdrop or an async error, and restores focus to a connected trigger element; progress ticks in Transfer do not drop clicks or reset focus.
5. Theme switching: Mermaid diagrams, CodeMirror, Milkdown, xterm.js, and uPlot update immediately on live theme switches without reopening tabs.

## 7. Approved decisions

All five open questions were approved by the owner on 2026-12-08 and recorded in [decision record 0020](decisions/0020-ui-polish-plan.md).

| # | Question | Options | Approved choice |
| --- | --- | --- | --- |
| 1 | Window titlebar style | Integrated titlebar (`hiddenInset` on macOS, `titleBarOverlay` on Windows, native on Linux) with centered `<active tab> · Boafodesk`, or keep native OS titlebar with dynamic window title | Integrated titlebar on macOS and Windows with native Linux fallback, matching the six theme samples |
| 2 | Top launcher toolbar | Slim icon-plus-label bar integrated into chrome, or remove bar in favor of a `+` new-tab menu and Command Palette | Keep a compact icon-plus-label bar with `flex-wrap: wrap` and existing accessible labels so all six E2E suites remain valid |
| 3 | Per-tab `⋮` actions button | Show `⋮` only on tab hover/focus-within (keeping right-click and `Shift+F10`), or remove `⋮` completely | Show on tab hover / focus-within and keep right-click plus `Shift+F10` |
| 4 | Status bar content | Show active tab metadata on the left and optional Speed throughput on the right (moving version/platform to Settings / About), or keep version/platform in the status bar | Move version/platform to Settings / About and group active tab + speed summary cleanly left/right |
| 5 | Release pacing | Ship Phase 1 (P0 fixes) as an immediate `v0.7.1` patch PR followed by `M5.5` for Phases 2 to 4, or combine everything into one `M5.5` milestone | Ship Phase 1 P0 hotfixes first as `v0.7.1` so IP Scanner and broken layouts land immediately, then run `M5.5` for Phases 2 to 4 |
