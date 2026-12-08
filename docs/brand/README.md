# Boafodesk logo

The Weave Tile logo: a diagonal woven pattern in gold, green, red and black fills the app tile, with a white monitor showing a terminal prompt in the middle.

| File | Use |
|------|-----|
| `boafodesk-logo.svg` | Full logo, for every size above 32 px |
| `boafodesk-logo-small.svg` | 32 px and below: wider weave, larger monitor. Also the tab icon of exported HTML pages |
| `boafodesk-logo-mono.svg` | One color, for places that cannot show the weave |

The app icons in `apps/desktop/build/` (`icon.icns`, `icon.ico` and the Linux PNGs in `icons/`) are built from these files. After changing the artwork, run this on macOS and commit the results:

```sh
node scripts/build-icons.mjs
```

It needs Google Chrome, which draws the SVGs, and the macOS tools `sips` and `iconutil`. Set `CHROME` to Chrome's executable if it is not in `/Applications`.
