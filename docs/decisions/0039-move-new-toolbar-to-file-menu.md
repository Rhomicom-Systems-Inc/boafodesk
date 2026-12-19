# Decision record 0039: Move the top New toolbar strip into File > New

Date: 2026-12-19. Status: accepted. Chosen by: the owner (request to move the top "New" strip to File > New sub-menus and/or another location to make more vertical room for tabs), reviewed by the consultant model. Owner should review: no.

This reverses row 2 of [record 0020](0020-ui-polish-plan.md), which kept the horizontal launcher toolbar above the dock. As the app gained more tab kinds, the wrapping strip took one or more rows of vertical height away from every editor, terminal, and viewer tab.

| # | Question | Options | Choice and reason | Owner should review |
| --- | --- | --- | --- | --- |
| 1 | Where the top launcher strip's actions move | File > New submenu only; File > New plus Activity Bar utility rail; File > New plus Activity Bar rail plus Tab Bar `+` button | File > New submenu plus both in-window zero-height triggers. `File > New` holds all 11 tab types grouped with separators, and `File` also holds `Connect to...` and `SSH quick connect...`. Inside the window, the Activity Bar gains a vertical bottom toolbar (`New` menu, `Open file`, `Connect to...`, `Open settings`) so actions stay reachable even when all tabs are closed, and each Dockview tab group header gains a `+` (`New tab`) menu next to `All tabs`. No horizontal chrome row remains above the dock. | no |
| 2 | Shortcut display in `File > New` and `File` | Leave off; show `terminal.new`, `transfer.newTab`, and `ssh.quickConnect` | Follow [record 0029](0029-file-menu-and-viewers.md) row A: `registerAccelerator: false` on Windows and Linux, and macOS sets accelerators only while no window is open so shortcuts never run twice. | no |
| 3 | Speed dashboard and IP Scanner duplicate behavior | Keep raw `open(kindId)` (allowing duplicate tabs); call `speed.openDashboard` and `netscan.open` | Call the existing commands, which focus an open Speed dashboard or IP Scanner tab instead of creating duplicates. | no |
| 4 | API spec tab creation command | Keep only `openSpecFile` and `openSpecUrl`; add `apiclient.newSpec` | Add `apiclient.newSpec` (`API: New spec`) so `File > New > API spec` and the in-window `New` menus open a blank spec tab through a normal command ID. | no |
