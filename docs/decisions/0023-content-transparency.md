# Decision record 0023: content transparency

Date: 2026-12-10. Status: accepted. Chosen by: the consultant model (Fable 5.2) with Claude, after the owner asked for a second slider. Owner should review: yes, for rows 1, 2 and 4.

The owner found text still easy to read at 80% background transparency and asked for a second slider that makes the remaining solid areas (the tab content area, terminals, the code and Markdown editors) translucent too. This replaces row J of record 0022, which kept terminals opaque.

| # | Question | Options | Choice and reason | Owner should review |
| --- | --- | --- | --- | --- |
| 1 | The default for the new setting `ui.surfaceTransparency` | Off, the same as the background slider, or half of it | Unset means half of the background transparency, which is what the content areas already did. Moving the slider sets a value from 0 to 80. "Use default" goes back to half | yes |
| 2 | Translucent layers stacked on each other (panel, tab container, editor) made the content darker than the slider said | Keep the stacking, or make the wrapper layers clear | While content transparency is on, `.kd-panel` and the tab content container are clear, so one layer carries the color. The default look changes: at 80% background transparency, content is now 60% opaque, where stacking made it about 94% | yes |
| 3 | How the terminal becomes translucent, since xterm needs solid colors | Give xterm a translucent theme color, or keep `terminal-bg` solid and let the host paint it | `terminal-bg` stays solid. The terminal and SSH hosts paint it through `color-mix` with `--kd-surface-opacity`. xterm gets `allowTransparency` and a clear background only when content is translucent at the time the terminal opens, because xterm cannot change that option later. A terminal opened while the setting is off stays solid until it is opened again | no |
| 4 | Dialogs and the theme badge sit on top of translucent content and became hard to read | Leave them, or give them the elevated surface color | Dialogs, the password prompt and the theme badge use `surface-elevated-bg`, which stays solid | yes |
| 5 | The setting in high contrast mode, or when the system reduces transparency | Apply it, or ignore it | Ignore it, as for the background slider. Both sliders are disabled with one note that says why | no |

## Risks noted with these choices

- Checked on macOS only. Windows 11 and Linux were not checked.
- Terminal selection colors on light themes over a translucent background were not checked.
- The code editor's line number gutter keeps its own background, because it stays fixed while the text scrolls. It is a little darker than the text area.
